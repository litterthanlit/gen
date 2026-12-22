import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { PieceDefinition, PieceMountContext, PieceTheme } from '../../gallery/types.ts';
import { clamp, createPrng, formatSeed, lerp, randInt, randRange, randomSeed } from '../art-utils.ts';
import {
  buildOpticalRibbonGeometry,
  createGalleryFloorMaterial,
  createPhaseRibbonMaterial,
  FILMIC_GRAIN_SHADER,
  MAX_MOLD_NODES,
  type PhaseThreadUniforms,
} from './shader.ts';

const FORM_NAMES = ['Veil', 'Orb', 'Loop', 'Vessel'] as const;
const PRESET_STOPS = [0, 0.45, 1, 1.48, 2, 2.46, 3] as const;
const FLOOR_Y = -1.96;

function describeMorphState(val: number): { label: string; slug: string } {
  const clamped = clamp(val, 0, FORM_NAMES.length - 1);
  const nearest = Math.round(clamped);
  if (Math.abs(clamped - nearest) <= 0.12) {
    const name = FORM_NAMES[nearest];
    return { label: name, slug: name.toLowerCase() };
  }
  const i0 = Math.floor(clamped);
  const i1 = Math.min(FORM_NAMES.length - 1, i0 + 1);
  return {
    label: `${FORM_NAMES[i0]} · ${FORM_NAMES[i1]}`,
    slug: `${FORM_NAMES[i0].toLowerCase()}-${FORM_NAMES[i1].toLowerCase()}`,
  };
}

interface MoldNodeState {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  ray: THREE.Vector3;
  strength: number;
}

/** Where the pointer aims at the sculpture, in sculpture-local space. */
interface PointerAim {
  pos: THREE.Vector3;
  ray: THREE.Vector3;
  onSculpture: boolean;
}

export const phasePiece: PieceDefinition = {
  id: 'phase',
  title: 'Phase',
  hint: 'Drag to mold · hold to pinch · scroll to morph',
  theme: 'dark',
  resetLabel: 'New',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'phase-canvas';
    canvas.setAttribute('aria-label', 'Phase translucent 3D monochrome optical-thread sculpture');
    stage.appendChild(canvas);

    // Minimal continuous bottom morph slider with active state name on top
    const slider = document.createElement('div');
    slider.className = 'morph-slider';
    slider.id = 'phase-morph-rail';

    const stateLabel = document.createElement('p');
    stateLabel.className = 'morph-label';
    stateLabel.id = 'phase-morph-label';
    stateLabel.textContent = FORM_NAMES[0];

    const sliderHit = document.createElement('div');
    sliderHit.className = 'morph-track-hit';
    sliderHit.id = 'phase-morph-slider';
    sliderHit.setAttribute('role', 'slider');
    sliderHit.setAttribute('tabindex', '0');
    sliderHit.setAttribute('aria-label', 'Sculpture form');
    sliderHit.setAttribute('aria-valuemin', '0');
    sliderHit.setAttribute('aria-valuemax', String(FORM_NAMES.length - 1));
    sliderHit.setAttribute('aria-valuenow', '0');
    sliderHit.setAttribute('aria-valuetext', FORM_NAMES[0]);

    const track = document.createElement('div');
    track.className = 'morph-track';

    const trackFill = document.createElement('div');
    trackFill.className = 'morph-track-fill';
    track.appendChild(trackFill);

    for (let i = 0; i < FORM_NAMES.length; i++) {
      const tick = document.createElement('span');
      tick.className = 'morph-tick';
      tick.style.left = `${(i / (FORM_NAMES.length - 1)) * 100}%`;
      track.appendChild(tick);
    }

    const thumb = document.createElement('div');
    thumb.className = 'morph-thumb';

    sliderHit.append(track, thumb);
    slider.append(stateLabel, sliderHit);
    stage.appendChild(slider);

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1.6, 0.1, 45);

    // Cinema post-processing pipeline: HDR RenderPass -> Interaction-gated Caustic Bloom -> Output -> Film Grain
    const composer = new EffectComposer(renderer);
    const renderPass = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(1440, 900), 0.0, 0.58, 0.78);
    bloomPass.enabled = false;
    const outputPass = new OutputPass();
    const grainPass = new ShaderPass(FILMIC_GRAIN_SHADER);
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);
    composer.addPass(grainPass);

    // Variable-width optical silk ribbons (224 parallel threads, zero cross-hatch grid)
    const geometry = buildOpticalRibbonGeometry(224, 188);
    const mainMat = createPhaseRibbonMaterial(false);
    const reflectMat = createPhaseRibbonMaterial(true);

    const sculptureGroup = new THREE.Group();
    const threadMesh = new THREE.Mesh(geometry, mainMat.material);
    threadMesh.frustumCulled = false;
    sculptureGroup.add(threadMesh);
    scene.add(sculptureGroup);

    // Subtle darkroom floor reflection + matte gallery studio floor plane
    const reflectGroup = new THREE.Group();
    const reflectMesh = new THREE.Mesh(geometry, reflectMat.material);
    reflectMesh.frustumCulled = false;
    reflectGroup.add(reflectMesh);
    scene.add(reflectGroup);

    const floorGeo = new THREE.PlaneGeometry(16, 16, 1, 1);
    const floorMat = createGalleryFloorMaterial();
    const floorMesh = new THREE.Mesh(floorGeo, floorMat.material);
    floorMesh.rotation.x = -Math.PI * 0.5;
    floorMesh.position.set(0, FLOOR_Y, 0);
    scene.add(floorMesh);

    const allUniformSets: PhaseThreadUniforms[] = [mainMat.uniforms, reflectMat.uniforms];

    let isLightMode = document.documentElement.dataset.theme !== 'dark';
    const applyTheme = (light: boolean) => {
      isLightMode = light;
      const { ground } = mainMat.syncTheme(light);
      reflectMat.syncTheme(light);
      floorMat.syncTheme(light);
      scene.background = ground;
      renderer.setClearColor(ground, 1);

      // ACES Filmic in Darkroom; exact unshifted warm cotton-rag tone in Light mode
      renderer.toneMapping = light ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = light ? 1.0 : 1.04;
      if (light) {
        bloomPass.enabled = false;
        bloomPass.strength = 0;
      }

      // Mirror reflection shines softly on darkroom concrete; light mode uses soft ambient floor shadow instead
      reflectMesh.visible = !light;
      grainPass.uniforms.uIsLight.value = light ? 1 : 0;
    };
    applyTheme(isLightMode);

    // Seeded harmonic voice
    let currentSeed = randomSeed();
    function applyHarmonicSeed(seed: number): void {
      currentSeed = seed;
      const rng = createPrng(seed);
      const harmA = randInt(rng, 2, 5);
      const harmB = randRange(rng, 1.8, 3.8);
      const twist = rng() > 0.5 ? 1.5 : 2.5;
      for (const u of allUniformSets) {
        u.uHarmA.value = harmA;
        u.uHarmB.value = harmB;
        u.uTwist.value = twist;
      }
    }
    applyHarmonicSeed(currentSeed);

    // Morph state (0 = Veil, 1 = Orb, 2 = Loop, 3 = Vessel; continuous in-between creases)
    let morph = 0.0;
    let targetMorph = 0.0;
    let morphVel = 0;
    let railScrubbing = false;
    let sliderMotion = 0;
    let interactGlow = 0;
    let lastLabel = FORM_NAMES[0] as string;

    function syncRailUi(): void {
      const frac = clamp(morph / (FORM_NAMES.length - 1), 0, 1);
      const pct = `${(frac * 100).toFixed(3)}%`;
      thumb.style.left = pct;
      trackFill.style.width = pct;

      const { label } = describeMorphState(morph);
      if (label !== lastLabel) {
        lastLabel = label;
        stateLabel.textContent = label;
      }
      sliderHit.setAttribute('aria-valuenow', morph.toFixed(2));
      sliderHit.setAttribute('aria-valuetext', label);
    }

    function morphTo(nextVal: number, announceLabel?: string): void {
      targetMorph = clamp(nextVal, 0, FORM_NAMES.length - 1);
      if (prefersReducedMotion()) {
        morph = targetMorph;
        morphVel = 0;
        syncRailUi();
      }
      if (announceLabel) {
        announce(announceLabel);
      }
      ensureLoop();
    }

    // Continuous 1:1 slider scrub (zero forced snapping so every in-between crease is playable)
    let railPointerId: number | null = null;

    function scrubFromClientX(clientX: number): void {
      const rect = sliderHit.getBoundingClientRect();
      const frac = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const nextVal = frac * (FORM_NAMES.length - 1);
      const delta = Math.abs(nextVal - morph);
      sliderMotion = clamp(sliderMotion + delta * 4.5, 0, 1);
      targetMorph = nextVal;
      morph = nextVal;
      morphVel = 0;
      syncRailUi();
      ensureLoop();
    }

    const onRailPointerDown = (event: PointerEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      railPointerId = event.pointerId;
      railScrubbing = true;
      userTookControl = true;
      slider.dataset.active = 'true';
      sliderHit.setPointerCapture(event.pointerId);
      scrubFromClientX(event.clientX);
    };

    const onRailPointerMove = (event: PointerEvent): void => {
      if (railPointerId !== event.pointerId) return;
      scrubFromClientX(event.clientX);
    };

    const onRailPointerUp = (event: PointerEvent): void => {
      if (railPointerId !== event.pointerId) return;
      if (sliderHit.hasPointerCapture(event.pointerId)) {
        sliderHit.releasePointerCapture(event.pointerId);
      }
      railPointerId = null;
      railScrubbing = false;
      delete slider.dataset.active;
    };

    const onSliderKeyDown = (event: KeyboardEvent): void => {
      const step = event.shiftKey ? 0.01 : 0.05;
      let next: number | null = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
        next = targetMorph + step;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
        next = targetMorph - step;
      } else if (event.key === 'PageUp') {
        next = targetMorph + 0.5;
      } else if (event.key === 'PageDown') {
        next = targetMorph - 0.5;
      } else if (event.key === 'Home') {
        next = 0;
      } else if (event.key === 'End') {
        next = FORM_NAMES.length - 1;
      }
      if (next !== null) {
        event.preventDefault();
        userTookControl = true;
        morphTo(next);
      }
    };

    sliderHit.addEventListener('pointerdown', onRailPointerDown);
    sliderHit.addEventListener('pointermove', onRailPointerMove);
    sliderHit.addEventListener('pointerup', onRailPointerUp);
    sliderHit.addEventListener('pointercancel', onRailPointerUp);
    sliderHit.addEventListener('keydown', onSliderKeyDown);

    let centerY = 0;

    function syncViewport(): void {
      const rect = stage.getBoundingClientRect();
      const viewW = Math.max(320, rect.width || window.innerWidth);
      const viewH = Math.max(240, rect.height || window.innerHeight);
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));

      renderer.setPixelRatio(dpr);
      renderer.setSize(viewW, viewH, false);
      composer.setPixelRatio(dpr);
      composer.setSize(viewW, viewH);
      bloomPass.setSize(viewW, viewH);

      const aspect = viewW / viewH;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();

      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      const tanHalf = Math.tan(fovRad * 0.5);
      const topInsetFrac = getTopInset() / viewH;
      const bottomRailFrac = 68 / viewH;
      const usableHFrac = Math.max(0.55, 1 - topInsetFrac - bottomRailFrac);

      const distH = 2.02 / (tanHalf * usableHFrac);
      const distW = 2.68 / (tanHalf * aspect);
      const dist = Math.max(distH, distW);

      // Slight elevated museum camera angle so the glossy darkroom floor reflection shows gently below
      camera.position.set(0, 0.34, dist);
      camera.lookAt(0, -0.14, 0);

      const visibleWorldH = 2 * dist * tanHalf;
      centerY = (bottomRailFrac - topInsetFrac) * visibleWorldH * 0.22 + 0.08;
      sculptureGroup.position.set(0, centerY, 0);

      const floorY = centerY + FLOOR_Y;
      floorMesh.position.set(0, floorY, 0);
      // Mirror reflection across y = floorY
      reflectGroup.position.set(0, 2 * floorY - centerY, 0);
      reflectGroup.scale.set(1, -1, 1);

      const focusZ = Math.hypot(camera.position.z, camera.position.y - centerY) - 0.35;
      for (const u of allUniformSets) {
        u.uResolution.value.set(viewW * dpr, viewH * dpr);
        u.uFocusZ.value = focusZ;
        u.uFloorY.value = floorY;
      }

      syncRailUi();
    }

    // 3D rotation, inertia, mold nodes, pinch & shockwave state
    let yaw = 0.26;
    let pitch = 0.14;
    let velYaw = 0;
    let velPitch = 0;
    let userTookControl = false;

    const moldNodes: MoldNodeState[] = [];
    for (let i = 0; i < MAX_MOLD_NODES; i++) {
      moldNodes.push({
        pos: new THREE.Vector3(),
        dir: new THREE.Vector3(),
        ray: new THREE.Vector3(0, 0, -1),
        strength: 0,
      });
    }
    let nextMoldIdx = 0;

    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const interactionPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const hitWorld = new THREE.Vector3();
    const prevLocal = new THREE.Vector3();
    const invMatrix = new THREE.Matrix4();
    const worldSphere = new THREE.Sphere(new THREE.Vector3(), 1.95);

    let activePointerId: number | null = null;
    let interactionMode: 'none' | 'mold' | 'orbit' = 'none';
    let hoverActive = false;
    let hoverStrength = 0;
    let pinchStrength = 0;
    let downTime = 0;
    let lastClientX = 0;
    let lastClientY = 0;
    let travelPx = 0;
    let hasPrevLocal = false;

    function projectPointer(clientX: number, clientY: number): PointerAim {
      const rect = canvas.getBoundingClientRect();
      ndc.set(
        ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1),
      );
      raycaster.setFromCamera(ndc, camera);

      const veilFactor = 1 - clamp(morph, 0, 1);
      worldSphere.center.copy(sculptureGroup.position);
      worldSphere.radius = lerp(1.75, 2.55, veilFactor);
      const onSculpture = raycaster.ray.intersectsSphere(worldSphere);

      interactionPlane.setFromNormalAndCoplanarPoint(
        new THREE.Vector3(0, 0, 1),
        sculptureGroup.position,
      );
      raycaster.ray.intersectPlane(interactionPlane, hitWorld);

      sculptureGroup.updateMatrixWorld(true);
      invMatrix.copy(sculptureGroup.matrixWorld).invert();
      return {
        pos: hitWorld.clone().applyMatrix4(invMatrix),
        ray: raycaster.ray.direction.clone().transformDirection(invMatrix),
        onSculpture,
      };
    }

    function triggerPulseAt(aim: PointerAim, amp = 1.0): void {
      for (const u of allUniformSets) {
        u.uPulsePos.value.copy(aim.pos);
        u.uPulseRay.value.copy(aim.ray);
        u.uPulseAge.value = 0;
        u.uPulseAmp.value = amp;
      }
    }

    function addMoldPull(aim: PointerAim, delta: THREE.Vector3): void {
      const node = moldNodes[nextMoldIdx];
      nextMoldIdx = (nextMoldIdx + 1) % MAX_MOLD_NODES;
      node.pos.copy(aim.pos);
      node.ray.copy(aim.ray);
      const len = delta.length();
      if (len > 0.001) {
        node.dir.copy(delta).divideScalar(len);
        // Pull as far as the hand moved; any more and the silk overshoots the pointer
        node.strength = Math.min(len, 0.62);
      }
    }

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (activePointerId !== null) return;
      userTookControl = true;
      activePointerId = event.pointerId;
      downTime = performance.now();
      lastClientX = event.clientX;
      lastClientY = event.clientY;
      travelPx = 0;

      const aim = projectPointer(event.clientX, event.clientY);
      const forceOrbit = event.button === 2 || event.shiftKey || !aim.onSculpture;
      interactionMode = forceOrbit ? 'orbit' : 'mold';

      prevLocal.copy(aim.pos);
      hasPrevLocal = true;
      for (const u of allUniformSets) {
        u.uPointerRay.value.copy(aim.ray);
        u.uHoverPos.value.copy(aim.pos);
        u.uPinchPos.value.copy(aim.pos);
      }

      canvas.setPointerCapture(event.pointerId);
      canvas.setAttribute('data-cursor', 'grabbing');
      ensureLoop();
    };

    const onPointerMove = (event: PointerEvent): void => {
      const aim = projectPointer(event.clientX, event.clientY);
      hoverActive = aim.onSculpture;
      for (const u of allUniformSets) {
        u.uPointerRay.value.copy(aim.ray);
        u.uHoverPos.value.copy(aim.pos);
      }

      if (activePointerId === event.pointerId) {
        const dx = event.clientX - lastClientX;
        const dy = event.clientY - lastClientY;
        lastClientX = event.clientX;
        lastClientY = event.clientY;
        travelPx += Math.hypot(dx, dy);

        if (interactionMode === 'orbit') {
          yaw += dx * 0.0068;
          pitch = clamp(pitch + dy * 0.0058, -1.25, 1.25);
          velYaw = dx * 0.0045;
          velPitch = dy * 0.0038;
        } else if (interactionMode === 'mold') {
          for (const u of allUniformSets) {
            u.uPinchPos.value.copy(aim.pos);
          }
          if (hasPrevLocal) {
            const delta = aim.pos.clone().sub(prevLocal);
            if (delta.length() > 0.045) {
              addMoldPull(aim, delta);
              prevLocal.copy(aim.pos);
            }
          }
          yaw += dx * 0.0014;
          pitch = clamp(pitch + dy * 0.0011, -1.1, 1.1);
        }
        ensureLoop();
      } else {
        canvas.setAttribute('data-cursor', aim.onSculpture ? 'grab' : 'move');
      }
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (activePointerId !== event.pointerId) return;
      const aim = projectPointer(event.clientX, event.clientY);
      const heldMs = performance.now() - downTime;

      if (!prefersReducedMotion()) {
        if (interactionMode === 'mold' && (travelPx < 10 || heldMs > 240)) {
          triggerPulseAt(aim, heldMs > 240 ? 1.15 : 0.85);
        }
      }

      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      activePointerId = null;
      interactionMode = 'none';
      hasPrevLocal = false;
      canvas.setAttribute('data-cursor', hoverActive ? 'grab' : 'move');
      ensureLoop();
    };

    const onPointerLeave = (): void => {
      if (activePointerId !== null) return;
      hoverActive = false;
      canvas.removeAttribute('data-cursor');
    };

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      userTookControl = true;
      const delta = event.deltaY * 0.0014;
      targetMorph = clamp(targetMorph + delta, 0, FORM_NAMES.length - 1);
      if (prefersReducedMotion()) {
        morph = targetMorph;
        syncRailUi();
        renderFrame(0);
      }
      ensureLoop();
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const t = event.target as HTMLElement | null;
      if (t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA') return;
      if (event.key >= '1' && event.key <= '4') {
        const idx = Number(event.key) - 1;
        userTookControl = true;
        morphTo(idx, FORM_NAMES[idx]);
      }
    };

    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);

    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let introFade = prefersReducedMotion() ? 1 : 0;

    function renderFrame(dt: number): void {
      const reduced = prefersReducedMotion();
      const isPinching =
        interactionMode === 'mold' &&
        travelPx < 14 &&
        performance.now() - downTime > 180;

      if (!reduced) {
        elapsed += dt;
        introFade = Math.min(1, introFade + dt * 2.4);

        if (!railScrubbing) {
          const diff = targetMorph - morph;
          const force = diff * 26 - morphVel * 8.2;
          morphVel += force * dt;
          morph = clamp(morph + morphVel * dt, 0, FORM_NAMES.length - 1);
          if (Math.abs(diff) < 0.0008 && Math.abs(morphVel) < 0.002) {
            morph = targetMorph;
            morphVel = 0;
          }
          syncRailUi();
        }

        if (!userTookControl) {
          yaw += dt * 0.14;
          pitch = 0.14 + Math.sin(elapsed * 0.25) * 0.05;
        } else if (interactionMode !== 'orbit') {
          yaw += velYaw;
          pitch = clamp(pitch + velPitch, -1.25, 1.25);
          const drag = Math.pow(0.06, dt);
          velYaw *= drag;
          velPitch *= drag;
        }

        hoverStrength = lerp(
          hoverStrength,
          hoverActive && interactionMode === 'none' ? 1.0 : 0.0,
          Math.min(1, dt * 6.0),
        );
        pinchStrength = lerp(pinchStrength, isPinching ? 1.0 : 0.0, Math.min(1, dt * 5.2));

        if (mainMat.uniforms.uPulseAmp.value > 0.004) {
          const nextAge = mainMat.uniforms.uPulseAge.value + dt;
          const nextAmp = mainMat.uniforms.uPulseAmp.value * Math.pow(0.24, dt);
          const clampedAmp = nextAmp < 0.004 ? 0 : nextAmp;
          for (const u of allUniformSets) {
            u.uPulseAge.value = nextAge;
            u.uPulseAmp.value = clampedAmp;
          }
        }
      } else {
        introFade = 1;
        hoverStrength = 0;
        pinchStrength = isPinching ? 1 : 0;
      }

      // Reduced motion keeps the molded shape instead of letting it drift back
      const moldDecay = reduced ? 1 : Math.pow(0.84, dt);
      for (let i = 0; i < MAX_MOLD_NODES; i++) {
        const n = moldNodes[i];
        n.strength *= moldDecay;
        if (n.strength < 0.002) n.strength = 0;
        for (const u of allUniformSets) {
          u.uMoldPos.value[i].set(n.pos.x, n.pos.y, n.pos.z, n.strength);
          u.uMoldDir.value[i].set(n.dir.x, n.dir.y, n.dir.z, 0);
          u.uMoldRay.value[i].copy(n.ray);
        }
      }

      let targetGlow = 0;
      if (!reduced) {
        sliderMotion = Math.max(0, sliderMotion * Math.pow(0.002, dt) - dt * 0.65);
        if (interactionMode === 'mold') {
          targetGlow = Math.max(targetGlow, 0.85 + pinchStrength * 0.15);
        } else if (interactionMode === 'orbit') {
          targetGlow = Math.max(targetGlow, 0.42);
        }
        if (sliderMotion > 0.02 || Math.abs(morphVel) > 0.08) {
          targetGlow = Math.max(
            targetGlow,
            clamp(Math.abs(morphVel) * 0.5 + sliderMotion * 0.52, 0, 0.72),
          );
        }
        if (mainMat.uniforms.uPulseAmp.value > 0.02) {
          targetGlow = Math.max(targetGlow, clamp(mainMat.uniforms.uPulseAmp.value * 0.9, 0, 1.0));
        }

        // Fast luminous attack under a hand, crisp photographic cool-down back to razor-sharp rest
        const rate = targetGlow > interactGlow ? 9.0 : 4.2;
        interactGlow = lerp(interactGlow, targetGlow, Math.min(1, dt * rate));
        if (interactGlow < 0.004 && targetGlow === 0) {
          interactGlow = 0;
        }
      } else {
        interactGlow = 0;
      }

      if (!isLightMode) {
        const activeBloom = interactGlow > 0.004;
        bloomPass.enabled = activeBloom;
        bloomPass.strength = activeBloom ? interactGlow * 0.42 : 0;
      } else {
        bloomPass.enabled = false;
        bloomPass.strength = 0;
      }

      sculptureGroup.rotation.set(pitch, yaw, 0);
      reflectGroup.rotation.set(pitch, yaw, 0);

      for (const u of allUniformSets) {
        u.uTime.value = reduced ? 0 : elapsed;
        u.uMorph.value = morph;
        u.uHoverStrength.value = hoverStrength;
        u.uPinchStrength.value = pinchStrength;
        u.uInteractGlow.value = interactGlow;
        u.uIntro.value = introFade;
      }
      grainPass.uniforms.uTime.value = reduced ? 0 : elapsed;

      composer.render();
    }

    function frameStep(now: number): void {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      renderFrame(dt);

      // Under reduced motion only a pressed pointer drives frames, so nothing moves on its own
      if (prefersReducedMotion() && activePointerId === null) {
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
      applyHarmonicSeed(randomSeed());
      for (const n of moldNodes) {
        n.strength = 0;
      }
      for (const u of allUniformSets) {
        u.uPulseAmp.value = 0;
      }
      const nextStop =
        PRESET_STOPS.find((stop) => stop > targetMorph + 0.08) ?? PRESET_STOPS[0];
      const { label } = describeMorphState(nextStop);
      morphTo(nextStop, label);
      introFade = prefersReducedMotion() ? 1 : 0.25;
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
          composer.render();
          const { slug } = describeMorphState(morph);
          return {
            dataUrl: renderer.domElement.toDataURL('image/png'),
            filename: `gen-phase-${slug}-${formatSeed(currentSeed)}.png`,
          };
        } catch {
          return null;
        }
      },
      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        sliderHit.removeEventListener('pointerdown', onRailPointerDown);
        sliderHit.removeEventListener('pointermove', onRailPointerMove);
        sliderHit.removeEventListener('pointerup', onRailPointerUp);
        sliderHit.removeEventListener('pointercancel', onRailPointerUp);
        sliderHit.removeEventListener('keydown', onSliderKeyDown);
        canvas.removeEventListener('contextmenu', onContextMenu);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('wheel', onWheel);
        window.removeEventListener('keydown', onKeyDown);
        composer.dispose();
        geometry.dispose();
        floorGeo.dispose();
        mainMat.material.dispose();
        reflectMat.material.dispose();
        floorMat.material.dispose();
        renderer.dispose();
        slider.remove();
        canvas.remove();
      },
    };
  },
};
