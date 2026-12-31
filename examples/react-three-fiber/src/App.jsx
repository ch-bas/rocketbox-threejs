import { Canvas, extend, useFrame, useThree } from '@react-three/fiber';
import { Component, Suspense, useEffect, useRef, useState } from 'react';
import { avatarUrl, clipSetUrl, clipSkeletonFor, loadClipSet } from 'rocketbox-threejs';
import { useAvatar, useAvatarAnimator } from 'rocketbox-threejs/r3f';
import { NeutralToneMapping } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  BASE_HINT,
  CAMERA_FOV,
  CAMERA_TARGET,
  animationsBase,
  cameraDistanceForAspect,
  cameraPositionForAspect,
  loadFailureLine,
} from './framing.js';

extend({ OrbitControls });

// Where the .glb files are served from: ?base=<url>, else VITE_AVATAR_BASE,
// else ./avatars/ (public/avatars/ in this project).
const BASE_PARAM = new URLSearchParams(location.search).get('base');
const AVATAR_BASE = BASE_PARAM ?? import.meta.env.VITE_AVATAR_BASE ?? './avatars/';
// The clip sets are in animations/ beside the avatars, as in a release.
const ANIM_BASE = animationsBase(AVATAR_BASE, location.href);

const FEMALE = avatarUrl({ id: 'Female_Adult_01', lod: 'mid', baseUrl: AVATAR_BASE });
const MALE = avatarUrl({ id: 'Male_Adult_01', lod: 'mid', baseUrl: AVATAR_BASE });

// A missing file should not hide the people loaded from the other file.
class AvatarBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error(error);
    this.props.onStatus('failed');
  }

  render() {
    return this.state.failed ? null : <Suspense fallback={null}>{this.props.children}</Suspense>;
  }
}

function Person({ url, onStatus, position, clip, smile, jawOpen, blinkOffset }) {
  const avatar = useAvatar(url);
  const animator = useAvatarAnimator(avatar);
  useEffect(() => {
    if (avatar) onStatus('ready');
  }, [avatar, onStatus]);

  // The hook advances the mixer. The clip request belongs to this effect.
  useEffect(() => {
    if (!avatar || !animator) return;
    const abort = new AbortController();
    const url = clipSetUrl(clipSkeletonFor(avatar) ?? 'female', ANIM_BASE);
    loadClipSet(url, { signal: abort.signal })
      .then((clips) => {
        if (abort.signal.aborted) return; // arrived just as the person went
        const found = clips.clipFor(clip, avatar) ?? clips.clipFor('idle', avatar);
        // Started at different times, so two people on one clip do not move as one.
        if (found) animator.play(found).time = blinkOffset % found.duration;
      })
      .catch((error) => {
        if (abort.signal.aborted) return; // cancelled, not failed
        console.error('Could not load the clips from %s, so the people stand still:', url, error);
      });
    return () => abort.abort();
  }, [avatar, animator, clip, blinkOffset]);

  // Face shapes from React state.
  useEffect(() => {
    if (!avatar) return;
    avatar.setMorph('AK_44_MouthSmileLeft', smile);
    avatar.setMorph('AK_45_MouthSmileRight', smile);
    avatar.setMorph('AK_25_JawOpen', jawOpen);
  }, [avatar, smile, jawOpen]);

  // The blink also runs each frame.
  useFrame(({ clock }) => {
    if (!avatar) return;
    const phase = (clock.elapsedTime + blinkOffset) % 4;
    const blink = phase < 0.15 ? Math.sin((phase / 0.15) * Math.PI) : 0;
    avatar.setMorph('AK_09_EyeBlinkLeft', blink);
    avatar.setMorph('AK_10_EyeBlinkRight', blink);
  });

  // dispose={null}: the Avatar frees its own resources (shared with the other
  // copies), so React Three Fiber must not dispose them on unmount.
  return avatar ? <primitive object={avatar.scene} position={position} dispose={null} /> : null;
}

function People({ smile, jawOpen, onLoadFailures, onLoadingChange }) {
  const [female, setFemale] = useState('loading');
  const [male, setMale] = useState('loading');
  useEffect(() => {
    if (female === 'ready' && male === 'ready') document.body.dataset.ready = 'true';
    const failed = [];
    if (female === 'failed') failed.push(FEMALE);
    if (male === 'failed') failed.push(MALE);
    onLoadFailures(failed);
  }, [female, male, onLoadFailures]);
  const loading = female === 'loading' || male === 'loading';
  useEffect(() => {
    onLoadingChange(loading);
  }, [loading, onLoadingChange]);
  useEffect(() => () => onLoadFailures([]), [onLoadFailures]);
  useEffect(() => () => onLoadingChange(false), [onLoadingChange]);
  return (
    <>
      <AvatarBoundary onStatus={setFemale}>
        <Person url={FEMALE} onStatus={setFemale} position={[-0.85, 0, -0.3]} clip="idle" smile={smile} jawOpen={jawOpen} blinkOffset={0} />
        <Person url={FEMALE} onStatus={setFemale} position={[0.85, 0, -0.3]} clip="wave" smile={smile} jawOpen={jawOpen} blinkOffset={2.1} />
      </AvatarBoundary>
      <AvatarBoundary onStatus={setMale}>
        <Person url={MALE} onStatus={setMale} position={[0, 0, 0]} clip="idle_look_around" smile={smile} jawOpen={jawOpen} blinkOffset={1.3} />
      </AvatarBoundary>
    </>
  );
}

function Orbit() {
  const { camera, gl } = useThree();
  const controls = useRef(null);
  useFrame(() => controls.current?.update());
  return <orbitControls ref={controls} args={[camera, gl.domElement]} target={CAMERA_TARGET} />;
}

/**
 * Keeps all three people in view when the window is portrait: the camera
 * pulls back by aspect ratio (see framing.js). Once the visitor has orbited
 * or zoomed away from the framed position, a resize keeps their angle and
 * only scales the distance by the change in framing, so rotating a phone
 * from portrait to landscape does not leave the people tiny.
 */
function Framing() {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const framed = useRef(null);
  const framedAspect = useRef(null);
  useEffect(() => {
    const aspect = size.width / size.height;
    const position = cameraPositionForAspect(aspect);
    const untouched =
      framed.current === null ||
      camera.position.distanceTo({ x: framed.current[0], y: framed.current[1], z: framed.current[2] }) < 1e-6;
    if (untouched) {
      camera.position.set(...position);
    } else if (framedAspect.current !== null) {
      const scale = cameraDistanceForAspect(aspect) / cameraDistanceForAspect(framedAspect.current);
      if (scale !== 1) {
        camera.position.set(
          ...CAMERA_TARGET.map((value, i) => value + (camera.position.getComponent(i) - value) * scale),
        );
      }
    }
    framed.current = position;
    framedAspect.current = aspect;
  }, [camera, size]);
  return null;
}

/** Puts the renderer's GPU memory counts on window.__exampleInfo, to check that unmounting frees them. */
function Stats() {
  const gl = useThree((state) => state.gl);
  useFrame(() => {
    window.__exampleInfo = { ...gl.info.memory };
  });
  return null;
}

export function App() {
  const [smile, setSmile] = useState(0.7);
  const [jawOpen, setJawOpen] = useState(0.15);
  const [shown, setShown] = useState(true);
  const [loadFailures, setLoadFailures] = useState([]);
  const [loadingAvatars, setLoadingAvatars] = useState(false);
  const failureLine = loadFailureLine(loadFailures, BASE_PARAM !== null);
  return (
    <>
      <main className="panel">
        <h1>Rocketbox avatars: React Three Fiber</h1>
        <label>
          Smile <input type="range" min="0" max="1" step="0.01" value={smile} onChange={(e) => setSmile(Number(e.target.value))} />
        </label>
        <label>
          Jaw open <input type="range" min="0" max="1" step="0.01" value={jawOpen} onChange={(e) => setJawOpen(Number(e.target.value))} />
        </label>
        <label>
          <input id="shown" type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} /> Show the people (unchecked:
          the copies are disposed)
        </label>
        {/* Always mounted, so a screen reader hears the text arrive; below the controls, so they do not move when it goes. */}
        <p className="status" role="status">
          {loadingAvatars && !failureLine ? 'Loading the avatars…' : ''}
        </p>
        {failureLine && (
          <p className="error" role="alert">
            {failureLine.split(BASE_HINT).flatMap((part, i, parts) =>
              i < parts.length - 1 ? [part, <code key={i}>{BASE_HINT}</code>] : [part],
            )}
          </p>
        )}
        <p className="back">
          <a href="https://ch-bas.github.io/rocketbox-threejs/">rocketbox-threejs demo</a> ·{' '}
          <a href="https://github.com/ch-bas/rocketbox-threejs/tree/main/examples/react-three-fiber">Source</a>
        </p>
      </main>
      <Canvas
        camera={{ position: cameraPositionForAspect(innerWidth / innerHeight), fov: CAMERA_FOV }}
        onCreated={({ gl }) => {
          gl.toneMapping = NeutralToneMapping;
        }}
      >
        <color attach="background" args={['#1f232b']} />
        <hemisphereLight args={['#ffffff', '#40444c', 1.6]} />
        <directionalLight position={[1, 3, 2]} intensity={2.2} />
        <directionalLight position={[-2, 2, -2]} intensity={0.8} />
        {shown && (
          <People smile={smile} jawOpen={jawOpen} onLoadFailures={setLoadFailures} onLoadingChange={setLoadingAvatars} />
        )}
        <Framing />
        <Orbit />
        <Stats />
      </Canvas>
    </>
  );
}
