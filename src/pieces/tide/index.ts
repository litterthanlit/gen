import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { PieceDefinition, PieceMountContext, PieceTheme } from '../../gallery/types.ts';
import { clamp, formatSeed, lerp, randomSeed } from '../art-utils.ts';
import { createTideMaterial } from './material.ts';
import { SculptSimulation } from './simulation.ts';

export const tidePiece: PieceDefinition = {
  id: 'tide',
  title: 'Tide',
  hint: 'Drag to mold · right-drag to carve · tap to ripple',
  theme: 'dark',
  resetLabel: 'New',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'tide-canvas';
    canvas.setAttribute('aria-label', 'Tide interactive 3D monochrome liquid-silk water canvas');
    stage.appendChild(canvas);

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1.6, 0.1, 40);

    const composer = new EffectComposer(renderer);
    const renderPass = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(1440, 900), 0.24, 0.55, 0.76);
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);

    // Sculptable liquid-silk water surface
    const sim = new SculptSimulation(152, 104, 4.6, 3.0);
    let editionCounter = 0;
    sim.reseed(randomSeed(), editionCounter);

    const geometry = new THREE.PlaneGeometry(
      sim.widthWorld,
      sim.heightWorld,
      sim.cols - 1,
      sim.rows - 1,
    );

    const curvatureAttr = new THREE.BufferAttribute(new Float32Array(sim.count), 1);
    curvatureAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aCurvature', curvatureAttr);

    const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const normalAttr = geometry.getAttribute('normal') as THREE.BufferAttribute;
    normalAttr.setUsage(THREE.DynamicDrawUsage);

    const { material, uniforms, syncTheme } = createTideMaterial();
    const syncUniformsToSim = () => {
      uniforms.uLineDensity.value = sim.lineDensity;
      uniforms.uWarpStrength.value = sim.warpStrength;
      uniforms.uEchoPhase.value = sim.echoPhase;
    };
    syncUniformsToSim();

    const slabGroup = new THREE.Group();
    const slabMesh = new THREE.Mesh(geometry, material);
    slabGroup.add(slabMesh);

    // Invisible flat hit-plane aligned with the slab for rock-solid 1:1 pointer raycasting
    const hitGeo = new THREE.PlaneGeometry(sim.widthWorld, sim.heightWorld, 1, 1);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    const hitPlane = new THREE.Mesh(hitGeo, hitMat);
    slabGroup.add(hitPlane);
    scene.add(slabGroup);

    let isLightMode = document.documentElement.dataset.theme !== 'dark';
    const applyTheme = (light: boolean) => {
      isLightMode = light;
      const { ground } = syncTheme(light);
      scene.background = ground;
      renderer.setClearColor(ground, 1);
      renderer.toneMapping = light ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = light ? 1.0 : 1.06;
      bloomPass.enabled = !light;
      bloomPass.strength = light ? 0 : 0.24;
    };
    applyTheme(isLightMode);

    // Responsive viewport & framing
    let viewW = 1;
    let viewH = 1;
    let basePitch = -0.17;
    let userPitchOffset = 0;
    let targetYaw = 0;
    let targetPitch = basePitch;
    let smoothYaw = 0;
    let smoothPitch = basePitch;

    function syncViewport(): void {
      const rect = stage.getBoundingClientRect();
      viewW = Math.max(320, rect.width || window.innerWidth);
      viewH = Math.max(240, rect.height || window.innerHeight);
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));

      renderer.setPixelRatio(dpr);
      renderer.setSize(viewW, viewH, false);
      composer.setPixelRatio(dpr);
      composer.setSize(viewW, viewH);
      bloomPass.setSize(viewW, viewH);

      const aspect = viewW / viewH;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();

      // Fit the 3D slab cleanly inside the available viewport below the quiet top strip
      const topInsetFrac = getTopInset() / viewH;
      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      const tanHalfFov = Math.tan(fovRad * 0.5);

      const padW = viewW < 520 ? 1.1 : 1.18;
      const padH = viewW < 520 ? 1.24 : 1.22;
      const distForHeight = (sim.heightWorld * 0.5 * padH) / (tanHalfFov * (1 - topInsetFrac * 0.85));
      const distForWidth = (sim.widthWorld * 0.5 * padW) / (tanHalfFov * aspect);
      const dist = Math.max(distForHeight, distForWidth);

      camera.position.set(0, 0, dist);
      camera.lookAt(0, 0, 0);

      // Shift slab slightly downward in world units to center below the top strip
      const visibleWorldH = 2 * dist * tanHalfFov;
      slabGroup.position.set(0, -topInsetFrac * visibleWorldH * 0.36, 0);
    }

    // Raycaster & pointer molding session
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    let pointerInside = false;
    let pointerDown = false;
    let activePointerId: number | null = null;
    let carveMode = false;
    let downX = 0;
    let downY = 0;
    let dragTravel = 0;
    let lastHitUv: { u: number; v: number } | null = null;
    let pointerStrength = 0;

    function raycastSlab(clientX: number, clientY: number): { u: number; v: number } | null {
      const rect = canvas.getBoundingClientRect();
      const x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const y = -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
      ndc.set(x, y);

      // Gentle parallax target across viewport
      targetYaw = clamp(x * 0.085, -0.1, 0.1);
      targetPitch = clamp(basePitch + userPitchOffset - y * 0.055, -0.44, 0.16);

      slabGroup.updateMatrixWorld(true);
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(hitPlane, false);
      if (hits.length === 0 || !hits[0].uv) return null;

      // PlaneGeometry UV v runs 0 (bottom) -> 1 (top), while grid row 0 is top (+Y),
      // so flip v to align 1:1 with simulation row index!
      return {
        u: clamp(hits[0].uv.x, 0, 1),
        v: clamp(1 - hits[0].uv.y, 0, 1),
      };
    }

    function stampStroke(
      from: { u: number; v: number },
      to: { u: number; v: number },
      sculpting: boolean,
      carve: boolean,
    ): void {
      const du = to.u - from.u;
      const dv = to.v - from.v;
      const dist = Math.hypot(du, dv);
      const steps = Math.max(1, Math.min(18, Math.ceil(dist / 0.014)));
      const dirSign = carve ? -1 : 1;

      for (let s = 1; s <= steps; s++) {
        const k = s / steps;
        const u = lerp(from.u, to.u, k);
        const v = lerp(from.v, to.v, k);
        if (sculpting) {
          sim.applyBrush(
            u,
            v,
            du / steps,
            dv / steps,
            0.115,
            dirSign * (0.024 / Math.sqrt(steps)),
            dirSign * (0.018 / Math.sqrt(steps)),
          );
        } else {
          // Hover: gentle magnetic wake without permanently deforming the user's sculpture
          sim.applyBrush(
            u,
            v,
            du / steps,
            dv / steps,
            0.088,
            0,
            Math.min(0.016, dist * 0.35),
          );
        }
      }
    }

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (activePointerId !== null) return;
      const uv = raycastSlab(event.clientX, event.clientY);
      if (!uv) return;

      activePointerId = event.pointerId;
      pointerDown = true;
      pointerInside = true;
      carveMode = event.button === 2 || event.shiftKey;
      downX = event.clientX;
      downY = event.clientY;
      dragTravel = 0;
      lastHitUv = uv;
      uniforms.uPointerUv.value.set(uv.u, 1 - uv.v);
      canvas.setPointerCapture(event.pointerId);
      canvas.setAttribute('data-cursor', 'grabbing');

      // Initial tactile press impression
      const sign = carveMode ? -1 : 1;
      sim.applyBrush(uv.u, uv.v, 0, 0, 0.11, sign * 0.032, sign * 0.045);
      ensureLoop();
    };

    const onPointerMove = (event: PointerEvent): void => {
      const uv = raycastSlab(event.clientX, event.clientY);
      if (!uv) {
        if (!pointerDown) {
          pointerInside = false;
          lastHitUv = null;
          canvas.removeAttribute('data-cursor');
        }
        return;
      }

      pointerInside = true;
      uniforms.uPointerUv.value.set(uv.u, 1 - uv.v);

      if (pointerDown && activePointerId === event.pointerId) {
        dragTravel += Math.hypot(event.clientX - downX, event.clientY - downY);
        downX = event.clientX;
        downY = event.clientY;
        const from = lastHitUv ?? uv;
        stampStroke(from, uv, true, carveMode);
        lastHitUv = uv;
        canvas.setAttribute('data-cursor', 'grabbing');
        ensureLoop();
      } else if (!prefersReducedMotion()) {
        if (lastHitUv) {
          stampStroke(lastHitUv, uv, false, false);
        }
        lastHitUv = uv;
        canvas.setAttribute('data-cursor', 'grab');
        ensureLoop();
      }
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (activePointerId !== event.pointerId) return;
      const uv = raycastSlab(event.clientX, event.clientY) ?? lastHitUv;
      if (dragTravel < 8 && uv && !prefersReducedMotion()) {
        // Crisp tap triggers a physical shockwave across the sculpted topography
        sim.triggerRipple(uv.u, uv.v, carveMode ? -0.24 : 0.24);
      }
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      activePointerId = null;
      pointerDown = false;
      carveMode = false;
      canvas.setAttribute('data-cursor', pointerInside ? 'grab' : '');
    };

    const onPointerLeave = (): void => {
      if (pointerDown) return;
      pointerInside = false;
      lastHitUv = null;
      targetYaw = 0;
      targetPitch = basePitch + userPitchOffset;
      canvas.removeAttribute('data-cursor');
    };

    const onWheel = (event: WheelEvent): void => {
      if (prefersReducedMotion()) return;
      event.preventDefault();
      userPitchOffset = clamp(userPitchOffset + event.deltaY * 0.00045, -0.28, 0.28);
      targetPitch = clamp(basePitch + userPitchOffset, -0.44, 0.16);
      ensureLoop();
    };

    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    // Animation loop
    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let introFade = prefersReducedMotion() ? 1 : 0;

    function renderFrame(dt: number): void {
      const reduced = prefersReducedMotion();
      if (!reduced) {
        elapsed += dt;
        introFade = Math.min(1, introFade + dt * 2.2);
        smoothYaw = lerp(smoothYaw, targetYaw, Math.min(1, dt * 4.5));
        smoothPitch = lerp(smoothPitch, targetPitch, Math.min(1, dt * 4.5));
        pointerStrength = lerp(
          pointerStrength,
          pointerDown ? 1.0 : pointerInside ? 0.55 : 0,
          Math.min(1, dt * 5.5),
        );
      } else {
        smoothYaw = 0;
        smoothPitch = basePitch;
        pointerStrength = 0;
        introFade = 1;
      }

      slabGroup.rotation.set(smoothPitch, smoothYaw, 0);

      sim.stepAndWriteGeometry(
        dt,
        elapsed,
        reduced,
        posAttr.array as Float32Array,
        normalAttr.array as Float32Array,
        curvatureAttr.array as Float32Array,
      );
      posAttr.needsUpdate = true;
      normalAttr.needsUpdate = true;
      curvatureAttr.needsUpdate = true;

      uniforms.uTime.value = elapsed;
      uniforms.uPointerActive.value = pointerStrength;
      uniforms.uIntro.value = introFade;

      composer.render();
    }

    function frameStep(now: number): void {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      renderFrame(dt);

      if (prefersReducedMotion()) {
        rafId = 0;
        return;
      }
      rafId = window.requestAnimationFrame(frameStep);
    }

    function ensureLoop(): void {
      if (rafId === 0) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(frameStep);
      }
    }

    function regenerate(): void {
      editionCounter++;
      sim.reseed(randomSeed(), editionCounter);
      syncUniformsToSim();
      userPitchOffset = 0;
      targetPitch = basePitch;
      elapsed = 0;
      introFade = prefersReducedMotion() ? 1 : 0.15;
      renderFrame(0);
      ensureLoop();
    }

    const resizeObserver = new ResizeObserver(() => {
      syncViewport();
      renderFrame(0);
      ensureLoop();
    });
    resizeObserver.observe(stage);

    syncViewport();
    renderFrame(0);
    ensureLoop();

    return {
      reset() {
        regenerate();
      },
      onThemeChange(theme: PieceTheme) {
        applyTheme(theme === 'light');
        renderFrame(0);
      },
      exportImage() {
        try {
          // Render fresh buffer synchronously so WebGL PNG export is always crisp and non-blank
          composer.render();
          return {
            dataUrl: renderer.domElement.toDataURL('image/png'),
            filename: `gen-tide-${formatSeed(sim.seed)}.png`,
          };
        } catch {
          return null;
        }
      },
      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        canvas.removeEventListener('contextmenu', onContextMenu);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('wheel', onWheel);
        composer.dispose();
        geometry.dispose();
        material.dispose();
        hitGeo.dispose();
        hitMat.dispose();
        renderer.dispose();
        canvas.remove();
      },
    };
  },
};
