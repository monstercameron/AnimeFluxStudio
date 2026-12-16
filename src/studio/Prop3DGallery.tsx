import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ChevronLeft, ChevronRight, Copy, Check, X } from 'lucide-react';
import { PROP_LIBRARY, type PropCategory } from '../core/props';
import { STAGE_PROP_KINDS } from '../core/environments';
import { buildPropPrimitives } from '../renderer/PropBuilder';
import { buildStagePropObject } from '../renderer/StageBuilder';
import type { PropId, StagePropKind } from '../core/types';

const PROP_COLOR = '#d8dee9';
const ACCENT_COLOR = '#e11d48';

type GalleryPropCategory = Exclude<PropCategory, 'None'> | 'Scene Set';

interface GalleryPropEntry {
  key: string;
  id: string;
  kind: 'hand' | 'stage';
  name: string;
  category: GalleryPropCategory;
  detail: string;
  hasSmear?: boolean;
  handPropId?: PropId;
  stageKind?: StagePropKind;
  defaultColor?: string;
}

const ALL_PROPS: GalleryPropEntry[] = [
  ...PROP_LIBRARY.filter((p) => p.id !== 'none').map((p) => ({
    key: `hand:${p.id}`,
    id: p.id,
    kind: 'hand' as const,
    name: p.name,
    category: p.category as GalleryPropCategory,
    detail: p.promptPhrase || '—',
    hasSmear: p.hasSmear,
    handPropId: p.id,
  })),
  ...STAGE_PROP_KINDS.map((s) => ({
    key: `stage:${s.kind}`,
    id: s.kind,
    kind: 'stage' as const,
    name: s.name,
    category: 'Scene Set' as const,
    detail: s.description,
    stageKind: s.kind,
    defaultColor: s.defaultColor,
  })),
];

function buildEntryGroup(entry: GalleryPropEntry): THREE.Group {
  const group = new THREE.Group();

  if (entry.kind === 'hand' && entry.handPropId) {
    const propId = entry.handPropId;
    const primitives = buildPropPrimitives(propId);
    for (const prim of primitives) {
      const mat = new THREE.MeshStandardMaterial({
        color: prim.colorOverride ?? (prim.role === 'accent' ? ACCENT_COLOR : PROP_COLOR),
        roughness: prim.role === 'accent' ? 0.35 : 0.45,
        metalness: prim.role === 'accent' ? 0.25 : 0.35,
        side: propId === 'umbrella' || propId === 'visor' || propId === 'kasa_hat' ? THREE.DoubleSide : THREE.FrontSide,
      });
      const mesh = new THREE.Mesh(prim.geometry, mat);
      mesh.position.set(prim.offset[0], prim.offset[1], prim.offset[2]);
      if (prim.rotation) {
        mesh.rotation.set(prim.rotation[0], prim.rotation[1], prim.rotation[2]);
      }
      group.add(mesh);
    }
  } else if (entry.kind === 'stage' && entry.stageKind) {
    const stageObj = buildStagePropObject({
      id: `preview-${entry.stageKind}`,
      kind: entry.stageKind,
      label: entry.name,
      position: [0, 0, 0],
      rotationYDeg: 0,
      scale: entry.stageKind === 'pillar' ? [1, 2.4, 1] : [1, 1, 1],
      color: entry.defaultColor ?? '#94a3b8',
    });
    stageObj.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        const hex = (mesh.userData.baseColor as string) || entry.defaultColor || '#94a3b8';
        mesh.material = new THREE.MeshStandardMaterial({
          color: hex,
          roughness: 0.6,
          metalness: 0.15,
        });
      }
    });
    group.add(stageObj);
  }

  const box = new THREE.Box3().setFromObject(group);
  const center = box.getCenter(new THREE.Vector3());
  group.position.sub(center);

  const pivot = new THREE.Group();
  pivot.add(group);
  return pivot;
}

function disposeGroup(group: THREE.Object3D) {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else mesh.material.dispose();
    }
  });
}

function applyPreviewOrientation(pivot: THREE.Group, entry: GalleryPropEntry) {
  pivot.rotation.order = 'YXZ';
  if (entry.kind === 'stage') {
    pivot.rotation.set(0.24, -0.58, 0);
    return;
  }
  const id = entry.handPropId;
  if (entry.category === 'Firearm' || id === 'scanner' || id === 'paper_lantern') {
    pivot.rotation.set(-Math.PI / 2, -1.92, 0);
  } else if (
    entry.category === 'Blade' ||
    id === 'katana' ||
    id === 'bokken' ||
    id === 'wakizashi' ||
    id === 'odachi' ||
    id === 'saya' ||
    id === 'naginata' ||
    id === 'yari' ||
    id === 'bo_staff' ||
    id === 'kanabo' ||
    id === 'yumi' ||
    id === 'kunai' ||
    id === 'shuriken' ||
    id === 'tessen' ||
    id === 'staff'
  ) {
    pivot.rotation.set(0.22, -1.2, -0.55);
  } else if (id === 'flip_phone' || id === 'phone' || id === 'datapad' || id === 'book' || id === 'scroll') {
    pivot.rotation.set(-0.22, -0.55, 0);
  } else if (
    id === 'scouter' ||
    id === 'visor' ||
    id === 'binoculars' ||
    id === 'coffee_cup' ||
    id === 'sake_gourd' ||
    id === 'kasa_hat'
  ) {
    pivot.rotation.set(-Math.PI / 2 + 0.28, -0.55, 0);
  } else {
    pivot.rotation.set(0.25, 0.55, -0.32);
  }
}

// Render crisp 3D blocking thumbnails once using a single shared offscreen WebGLRenderer
let cachedThumbs: Record<string, string> | null = null;

function renderAllPropThumbnails(): Record<string, string> {
  if (cachedThumbs) return cachedThumbs;
  const out: Record<string, string> = {};
  const size = 320;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(size, size);
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
  keyLight.position.set(2.5, 3.5, 3);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.9);
  fillLight.position.set(-2.5, -1, 2);
  scene.add(fillLight);
  scene.add(new THREE.AmbientLight(0xffffff, 0.65));

  const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 40);

  for (const entry of ALL_PROPS) {
    const pivot = buildEntryGroup(entry);
    applyPreviewOrientation(pivot, entry);
    scene.add(pivot);

    const box = new THREE.Box3().setFromObject(pivot);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 0.05);
    const dist = (radius / Math.sin(((camera.fov / 2) * Math.PI) / 180)) * 1.24;
    camera.position.set(0, 0, dist);
    camera.lookAt(0, 0, 0);
    camera.near = Math.max(0.005, dist - radius * 3);
    camera.far = dist + radius * 3;
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    if (url.length > 100) out[entry.key] = url;

    scene.remove(pivot);
    disposeGroup(pivot);
  }

  renderer.dispose();
  if (Object.keys(out).length === ALL_PROPS.length) {
    cachedThumbs = out;
  }
  return out;
}

const Prop3DInspector: React.FC<{
  entry: GalleryPropEntry;
  position: string;
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}> = ({ entry, position, onPrev, onNext, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onPrev, onNext]);

  useEffect(() => {
    setCopied(false);
  }, [entry.key]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const width = Math.max(320, el.clientWidth || 640);
    const height = Math.max(320, el.clientHeight || 520);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    keyLight.position.set(2.5, 3.5, 3);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0x93c5fd, 1.0);
    fillLight.position.set(-2.5, -1, 2);
    scene.add(fillLight);
    scene.add(new THREE.AmbientLight(0xffffff, 0.7));

    const pivot = buildEntryGroup(entry);
    applyPreviewOrientation(pivot, entry);
    scene.add(pivot);

    const box = new THREE.Box3().setFromObject(pivot);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 0.05);
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.005, 80);
    let dist = (radius / Math.sin(((camera.fov / 2) * Math.PI) / 180)) * 1.32;
    const minDist = dist * 0.45;
    const maxDist = dist * 2.4;
    camera.position.set(0, 0, dist);
    camera.lookAt(0, 0, 0);

    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let autoSpin = true;

    const onDown = (e: PointerEvent) => {
      dragging = true;
      autoSpin = false;
      lastX = e.clientX;
      lastY = e.clientY;
      renderer.domElement.style.cursor = 'grabbing';
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      pivot.rotation.y += dx * 0.012;
      pivot.rotation.x += dy * 0.012;
    };
    const onUp = () => {
      dragging = false;
      renderer.domElement.style.cursor = 'grab';
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      dist = Math.min(maxDist, Math.max(minDist, dist * (1 + e.deltaY * 0.001)));
      camera.position.z = dist;
    };

    const ro = new ResizeObserver(() => {
      const w = Math.max(240, el.clientWidth);
      const h = Math.max(240, el.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(el);

    renderer.domElement.style.cursor = 'grab';
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerup', onUp);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (autoSpin) pivot.rotation.y += 0.01;
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      disposeGroup(pivot);
      renderer.dispose();
    };
  }, [entry]);

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(entry.id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="gallery-viewer"
      aria-label={entry.name}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="gallery-stage">
        {onPrev && (
          <button
            type="button"
            className="gallery-nav prev"
            onClick={onPrev}
            aria-label="Previous prop"
            style={{ position: 'absolute', left: 14, zIndex: 2 }}
          >
            <ChevronLeft size={20} />
          </button>
        )}
        <div
          ref={hostRef}
          style={{
            width: '100%',
            height: '100%',
            minHeight: 320,
            borderRadius: 8,
            background: 'radial-gradient(circle at 50% 45%, rgba(255,255,255,0.07), rgba(0,0,0,0.28))',
            overflow: 'hidden',
          }}
        />
        {onNext && (
          <button
            type="button"
            className="gallery-nav next"
            onClick={onNext}
            aria-label="Next prop"
            style={{ position: 'absolute', right: 14, zIndex: 2 }}
          >
            <ChevronRight size={20} />
          </button>
        )}
      </div>

      <aside className="gallery-aside" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
              {entry.kind === 'hand' ? '3D Hand Prop' : '3D Stage Set Piece'} · {position}
            </div>
            <h2 style={{ margin: 0, fontSize: 18 }}>{entry.name}</h2>
          </div>
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <dl style={{ display: 'grid', gridTemplateColumns: '96px 1fr', gap: '8px 12px', margin: 0, fontSize: 13 }}>
          <dt className="muted">Category</dt>
          <dd style={{ margin: 0 }}>{entry.category}</dd>
          <dt className="muted">Prop ID</dt>
          <dd style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <code>{entry.id}</code>
            <button type="button" className="btn ghost" onClick={copyId} style={{ padding: '2px 6px', fontSize: 12 }}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </dd>
          {entry.kind === 'hand' && (
            <>
              <dt className="muted">Motion smear</dt>
              <dd style={{ margin: 0 }}>{entry.hasSmear ? 'Yes (blade/swing trail)' : 'No'}</dd>
            </>
          )}
          <dt className="muted">{entry.kind === 'hand' ? 'Prompt cue' : 'Dimensions'}</dt>
          <dd style={{ margin: 0 }}>{entry.detail}</dd>
        </dl>

        <p className="muted" style={{ fontSize: 12, marginTop: 'auto', lineHeight: 1.5 }}>
          Drag to orbit, scroll to zoom.{' '}
          {entry.kind === 'hand' ? (
            <>
              Equip on any character’s hand in <strong>Stage</strong>, <strong>Characters</strong>, or via MCP (<code>add_actor</code> / <code>update_actor</code>).
            </>
          ) : (
            <>
              Place in the 3D scene in <strong>Stage → Art Department</strong> or via MCP (<code>add_stage_prop</code>).
            </>
          )}
        </p>
      </aside>
    </dialog>
  );
};

const CATEGORIES: Array<GalleryPropCategory | 'All'> = [
  'All',
  'Samurai',
  'Scene Set',
  'Blade',
  'Firearm',
  'Tech',
  'Everyday',
  'Magic',
];

export const Prop3DGallery: React.FC<{ query?: string }> = ({ query = '' }) => {
  const [category, setCategory] = useState<GalleryPropCategory | 'All'>('All');
  const [selected, setSelected] = useState<GalleryPropEntry | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>(() => cachedThumbs ?? {});

  useEffect(() => {
    if (!cachedThumbs) {
      setThumbs(renderAllPropThumbnails());
    }
  }, []);

  const entries = useMemo(() => {
    const term = query.trim().toLowerCase();
    return ALL_PROPS.filter((p) => {
      if (category !== 'All' && p.category !== category) return false;
      if (!term) return true;
      return (
        p.name.toLowerCase().includes(term) ||
        p.id.toLowerCase().includes(term) ||
        p.category.toLowerCase().includes(term) ||
        p.detail.toLowerCase().includes(term)
      );
    });
  }, [category, query]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {CATEGORIES.map((cat) => {
          const count = cat === 'All' ? ALL_PROPS.length : ALL_PROPS.filter((p) => p.category === cat).length;
          return (
            <button
              key={cat}
              type="button"
              className={`gallery-chip${category === cat ? ' active' : ''}`}
              aria-pressed={category === cat}
              onClick={() => setCategory(cat)}
            >
              {cat} <span>{count}</span>
            </button>
          );
        })}
        <span className="muted" style={{ fontSize: 12, marginLeft: 'auto' }}>
          Click any 3D prop to spin &amp; inspect.
        </span>
      </div>

      <div className="gallery-grid">
        {entries.map((entry) => (
          <button
            key={entry.key}
            type="button"
            className="gallery-card"
            onClick={() => setSelected(entry)}
            style={{ textAlign: 'left', cursor: 'pointer' }}
          >
            <div
              className="gallery-thumb"
              style={{
                background: 'radial-gradient(circle at 50% 45%, rgba(255,255,255,0.08), rgba(0,0,0,0.38))',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {thumbs[entry.key] ? (
                <img src={thumbs[entry.key]} alt={entry.name} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              ) : (
                <span className="muted" style={{ fontSize: 12 }}>Rendering 3D…</span>
              )}
              <div className="gallery-badges">
                <span className="gallery-badge">{entry.kind === 'hand' ? `3D · ${entry.category}` : '3D · Scene Set'}</span>
              </div>
            </div>
            <div className="gallery-meta">
              <div className="gallery-title">{entry.name}</div>
              <div className="gallery-sub">
                <code>{entry.id}</code>
              </div>
            </div>
          </button>
        ))}
      </div>

      {selected && (() => {
        const idx = entries.findIndex((p) => p.key === selected.key);
        return (
          <Prop3DInspector
            entry={selected}
            position={idx >= 0 ? `${idx + 1} of ${entries.length}` : ''}
            onPrev={idx > 0 ? () => setSelected(entries[idx - 1]) : undefined}
            onNext={idx >= 0 && idx < entries.length - 1 ? () => setSelected(entries[idx + 1]) : undefined}
            onClose={() => setSelected(null)}
          />
        );
      })()}
    </div>
  );
};
