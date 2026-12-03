import { useState, useMemo, useRef, useEffect, useCallback, Suspense } from 'react';
import type { ElementRef, FormEvent } from 'react';
import { Canvas, useFrame, extend } from '@react-three/fiber';
import {
  OrbitControls,
  PerspectiveCamera,
  shaderMaterial,
  Float,
  Stars,
  Sparkles,
  useTexture
} from '@react-three/drei';
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { MathUtils } from 'three';
import * as random from 'maath/random';
import { GestureRecognizer, FilesetResolver, DrawingUtils } from "@mediapipe/tasks-vision";
import Lightbox from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';

const BASE_URL = import.meta.env.BASE_URL;
const LIGHTBOX_PLUGINS = [Zoom];
const PHOTO_MANIFEST_URL = `${BASE_URL}private-photos/manifest.json`;
const PHOTO_BUNDLE_URL = `${BASE_URL}private-photos/photos.bin`;
const PHOTO_BUNDLE_CDN_URL =
  'https://cdn.jsdelivr.net/gh/Freya-source521/yyx-christmas-tree@main/public/private-photos/photos.bin';

type EncryptedPhotoManifest = {
  version: number;
  bundleId: string;
  algorithm: string;
  kdf: {
    name: string;
    hash: string;
    iterations: number;
    salt: string;
  };
  check: {
    iv: string;
    data: string;
  };
  photos: Array<{
    iv: string;
    type: string;
    offset: number;
    length: number;
  }>;
};

const base64ToBytes = (value: string) => {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
};

let encryptedManifestRequest: Promise<EncryptedPhotoManifest> | null = null;
let encryptedBundleRequest: Promise<ArrayBuffer> | null = null;
let encryptedBundleVersion = '';

const getEncryptedManifest = () => {
  if (!encryptedManifestRequest) {
    encryptedManifestRequest = fetch(PHOTO_MANIFEST_URL, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`Photo manifest request failed: ${response.status}`);
        return response.json() as Promise<EncryptedPhotoManifest>;
      })
      .catch((error) => {
        encryptedManifestRequest = null;
        throw error;
      });
  }
  return encryptedManifestRequest;
};

const fetchBundle = async (version: string) => {
  if (!import.meta.env.DEV) {
    try {
      const response = await fetch(`${PHOTO_BUNDLE_CDN_URL}?v=${encodeURIComponent(version)}`);
      if (response.ok) return response.arrayBuffer();
    } catch {
      // Fall back to the GitHub Pages copy below.
    }
  }

  const response = await fetch(PHOTO_BUNDLE_URL);
  if (!response.ok) throw new Error(`Encrypted photo bundle request failed: ${response.status}`);
  return response.arrayBuffer();
};

const getEncryptedBundle = (version: string) => {
  if (!encryptedBundleRequest || encryptedBundleVersion !== version) {
    encryptedBundleVersion = version;
    encryptedBundleRequest = fetchBundle(version).catch((error) => {
      encryptedBundleRequest = null;
      throw error;
    });
  }
  return encryptedBundleRequest;
};

const decryptPhotos = async (password: string, manifest: EncryptedPhotoManifest) => {
  const passwordKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: base64ToBytes(manifest.kdf.salt),
      iterations: manifest.kdf.iterations,
      hash: manifest.kdf.hash
    },
    passwordKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  const marker = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(manifest.check.iv) },
    key,
    base64ToBytes(manifest.check.data)
  );
  if (new TextDecoder().decode(marker) !== 'YYX_PRIVATE_GALLERY_V1') {
    throw new Error('Invalid photo passphrase');
  }

  const bundle = await getEncryptedBundle(manifest.bundleId);
  const urls: string[] = [];

  try {
    for (const photo of manifest.photos) {
      const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(photo.iv) },
        key,
        bundle.slice(photo.offset, photo.offset + photo.length)
      );
      urls.push(URL.createObjectURL(new Blob([decrypted], { type: photo.type })));
    }
  } catch (error) {
    urls.forEach((url) => URL.revokeObjectURL(url));
    throw error;
  }

  return urls;
};

// --- 视觉配置 ---
const CONFIG = {
  colors: {
    emerald: '#004225', // 纯正祖母绿
    gold: '#FFD700',
    silver: '#ECEFF1',
    red: '#D32F2F',
    green: '#2E7D32',
    white: '#FFFFFF',   // 纯白色
    warmLight: '#FFD54F',
    lights: ['#FF0000', '#00FF00', '#0000FF', '#FFFF00'], // 彩灯
    // 拍立得边框颜色池 (复古柔和色系)
    borders: ['#FFFAF0', '#F0E68C', '#E6E6FA', '#FFB6C1', '#98FB98', '#87CEFA', '#FFDAB9'],
    // 圣诞元素颜色
    giftColors: ['#D32F2F', '#FFD700', '#1976D2', '#2E7D32'],
    candyColors: ['#FF0000', '#FFFFFF']
  },
  counts: {
    foliage: 15000,
    ornaments: 300,   // 拍立得照片数量
    elements: 200,    // 圣诞元素数量
    lights: 400       // 彩灯数量
  },
  tree: { height: 22, radius: 9 } // 树体尺寸
};

// --- Shader Material (Foliage) ---
const FoliageMaterial = shaderMaterial(
  { uTime: 0, uColor: new THREE.Color(CONFIG.colors.emerald), uProgress: 0 },
  `uniform float uTime; uniform float uProgress; attribute vec3 aTargetPos; attribute float aRandom;
  varying vec2 vUv; varying float vMix;
  float cubicInOut(float t) { return t < 0.5 ? 4.0 * t * t * t : 0.5 * pow(2.0 * t - 2.0, 3.0) + 1.0; }
  void main() {
    vUv = uv;
    vec3 noise = vec3(sin(uTime * 1.5 + position.x), cos(uTime + position.y), sin(uTime * 1.5 + position.z)) * 0.15;
    float t = cubicInOut(uProgress);
    vec3 finalPos = mix(position, aTargetPos + noise, t);
    vec4 mvPosition = modelViewMatrix * vec4(finalPos, 1.0);
    gl_PointSize = (60.0 * (1.0 + aRandom)) / -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
    vMix = t;
  }`,
  `uniform vec3 uColor; varying float vMix;
  void main() {
    float r = distance(gl_PointCoord, vec2(0.5)); if (r > 0.5) discard;
    vec3 finalColor = mix(uColor * 0.3, uColor * 1.2, vMix);
    gl_FragColor = vec4(finalColor, 1.0);
  }`
);

const SnowMaterial = shaderMaterial(
  {
    uTime: 0,
    uPixelRatio: 1,
    uColor: new THREE.Color('#EAF7FF')
  },
  `uniform float uTime;
  uniform float uPixelRatio;
  attribute float aSpeed;
  attribute float aPhase;
  attribute float aSize;
  varying float vAlpha;
  void main() {
    vec3 animatedPosition = position;
    animatedPosition.y = mod(position.y - uTime * aSpeed + 18.0, 48.0) - 18.0;
    animatedPosition.x += sin(uTime * 0.18 + aPhase) * 0.45;
    animatedPosition.z += cos(uTime * 0.14 + aPhase) * 0.25;
    vec4 mvPosition = modelViewMatrix * vec4(animatedPosition, 1.0);
    gl_PointSize = clamp(aSize * uPixelRatio * (90.0 / -mvPosition.z), 1.0, 6.0);
    gl_Position = projectionMatrix * mvPosition;
    vAlpha = 0.45 + 0.35 * (sin(uTime * 0.7 + aPhase) * 0.5 + 0.5);
  }`,
  `uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    float distanceToCenter = length(gl_PointCoord - vec2(0.5));
    if (distanceToCenter > 0.5) discard;
    float alpha = smoothstep(0.5, 0.08, distanceToCenter) * vAlpha;
    gl_FragColor = vec4(uColor, alpha);
  }`
);

const HeartBurstMaterial = shaderMaterial(
  {
    uTime: 0,
    uProgress: 0,
    uOpacity: 1,
    uColor: new THREE.Color('#FF4FA3')
  },
  `uniform float uTime;
  uniform float uProgress;
  uniform float uOpacity;
  attribute vec3 aStart;
  attribute float aPhase;
  attribute float aSize;
  varying float vAlpha;
  void main() {
    float easedProgress = smoothstep(0.0, 1.0, uProgress);
    vec3 animatedPosition = mix(aStart, position, easedProgress);
    animatedPosition.x += sin(uTime * 2.0 + aPhase) * 0.035 * easedProgress;
    animatedPosition.y += cos(uTime * 1.7 + aPhase) * 0.035 * easedProgress;
    vec4 mvPosition = modelViewMatrix * vec4(animatedPosition, 1.0);
    gl_PointSize = clamp(aSize * (120.0 / -mvPosition.z), 1.0, 7.0);
    gl_Position = projectionMatrix * mvPosition;
    vAlpha = uOpacity * (0.7 + 0.3 * sin(uTime * 2.4 + aPhase));
  }`,
  `uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    float distanceToCenter = length(gl_PointCoord - vec2(0.5));
    if (distanceToCenter > 0.5) discard;
    float alpha = smoothstep(0.5, 0.08, distanceToCenter) * vAlpha;
    gl_FragColor = vec4(uColor, alpha);
  }`
);

extend({ FoliageMaterial, SnowMaterial, HeartBurstMaterial });

// --- Helper: Tree Shape ---
const getTreePosition = () => {
  const h = CONFIG.tree.height; const rBase = CONFIG.tree.radius;
  const y = (Math.random() * h) - (h / 2); const normalizedY = (y + (h/2)) / h;
  const currentRadius = rBase * (1 - normalizedY); const theta = Math.random() * Math.PI * 2;
  const r = Math.random() * currentRadius;
  return [r * Math.cos(theta), y, r * Math.sin(theta)];
};

// --- Component: Foliage ---
const Foliage = ({ state }: { state: 'CHAOS' | 'FORMED' }) => {
  const materialRef = useRef<THREE.ShaderMaterial>(null);
  const { positions, targetPositions, randoms } = useMemo(() => {
    const count = CONFIG.counts.foliage;
    const positions = new Float32Array(count * 3); const targetPositions = new Float32Array(count * 3); const randoms = new Float32Array(count);
    const spherePoints = random.inSphere(new Float32Array(count * 3), { radius: 25 }) as Float32Array;
    for (let i = 0; i < count; i++) {
      positions[i*3] = spherePoints[i*3]; positions[i*3+1] = spherePoints[i*3+1]; positions[i*3+2] = spherePoints[i*3+2];
      const [tx, ty, tz] = getTreePosition();
      targetPositions[i*3] = tx; targetPositions[i*3+1] = ty; targetPositions[i*3+2] = tz;
      randoms[i] = Math.random();
    }
    return { positions, targetPositions, randoms };
  }, []);
  useFrame((rootState, delta) => {
    if (materialRef.current) {
      materialRef.current.uniforms.uTime.value = rootState.clock.elapsedTime;
      const targetProgress = state === 'FORMED' ? 1 : 0;
      materialRef.current.uniforms.uProgress.value = MathUtils.damp(
        materialRef.current.uniforms.uProgress.value,
        targetProgress,
        1.5,
        delta
      );
    }
  });
  return (
    <points>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aTargetPos" args={[targetPositions, 3]} />
        <bufferAttribute attach="attributes-aRandom" args={[randoms, 1]} />
      </bufferGeometry>
      {/* @ts-expect-error React Three Fiber's custom material ref is not recognized by JSX types. */}
      <foliageMaterial ref={materialRef} transparent depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
};

// --- Component: Photo Ornaments (Double-Sided Polaroid) ---
const PhotoOrnaments = ({
  state,
  onPhotoClick,
  photoUrls
}: {
  state: 'CHAOS' | 'FORMED';
  onPhotoClick: (index: number) => void;
  photoUrls: string[];
}) => {
  const textures = useTexture(photoUrls);
  const count = CONFIG.counts.ornaments;
  const groupRef = useRef<THREE.Group>(null);

  const borderGeometry = useMemo(() => new THREE.PlaneGeometry(1.2, 1.5), []);
  const photoGeometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

  const data = useMemo(() => {
    return new Array(count).fill(0).map((_, i) => {
      const texture = textures[i % textures.length];
      const image = texture.image as { width?: number; height?: number } | undefined;
      const photoAspect = image?.width && image?.height ? image.width / image.height : 1;
      const chaosPos = new THREE.Vector3((Math.random()-0.5)*70, (Math.random()-0.5)*70, (Math.random()-0.5)*70);
      const h = CONFIG.tree.height; const y = (Math.random() * h) - (h / 2);
      const rBase = CONFIG.tree.radius;
      const currentRadius = (rBase * (1 - (y + (h/2)) / h)) + 0.5;
      const theta = Math.random() * Math.PI * 2;
      const targetPos = new THREE.Vector3(currentRadius * Math.cos(theta), y, currentRadius * Math.sin(theta));

      const isBig = Math.random() < 0.2;
      const baseScale = isBig ? 2.2 : 0.8 + Math.random() * 0.6;
      const weight = 0.8 + Math.random() * 1.2;
      const borderColor = CONFIG.colors.borders[Math.floor(Math.random() * CONFIG.colors.borders.length)];

      const rotationSpeed = {
        x: (Math.random() - 0.5) * 1.0,
        y: (Math.random() - 0.5) * 1.0,
        z: (Math.random() - 0.5) * 1.0
      };
      const chaosRotation = new THREE.Euler(Math.random()*Math.PI, Math.random()*Math.PI, Math.random()*Math.PI);

      return {
        chaosPos, targetPos, scale: baseScale, weight,
        textureIndex: i % textures.length,
        photoAspect,
        borderColor,
        currentPos: chaosPos.clone(),
        chaosRotation,
        rotationSpeed,
        wobbleOffset: Math.random() * 10,
        wobbleSpeed: 0.5 + Math.random() * 0.5
      };
    });
  }, [textures, count]);

  useFrame((stateObj, delta) => {
    if (!groupRef.current) return;
    const isFormed = state === 'FORMED';
    const time = stateObj.clock.elapsedTime;

    groupRef.current.children.forEach((group, i) => {
      const objData = data[i];
      const target = isFormed ? objData.targetPos : objData.chaosPos;

      objData.currentPos.lerp(target, delta * (isFormed ? 0.8 * objData.weight : 0.5));
      group.position.copy(objData.currentPos);

      if (isFormed) {
         const targetLookPos = new THREE.Vector3(group.position.x * 2, group.position.y + 0.5, group.position.z * 2);
         group.lookAt(targetLookPos);

         const wobbleX = Math.sin(time * objData.wobbleSpeed + objData.wobbleOffset) * 0.05;
         const wobbleZ = Math.cos(time * objData.wobbleSpeed * 0.8 + objData.wobbleOffset) * 0.05;
         group.rotation.x += wobbleX;
         group.rotation.z += wobbleZ;

      } else {
         group.rotation.x += delta * objData.rotationSpeed.x;
         group.rotation.y += delta * objData.rotationSpeed.y;
         group.rotation.z += delta * objData.rotationSpeed.z;
      }
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((obj, i) => {
        const photoWidth = obj.photoAspect >= 1 ? 1 : 1.2 * obj.photoAspect;
        const photoHeight = obj.photoAspect >= 1 ? 1 / obj.photoAspect : 1.2;
        return (
          <group
            key={i}
            scale={[obj.scale, obj.scale, obj.scale]}
            rotation={state === 'CHAOS' ? obj.chaosRotation : [0,0,0]}
            onClick={(event) => {
              event.stopPropagation();
              document.body.style.cursor = 'default';
              onPhotoClick(obj.textureIndex);
            }}
            onPointerOver={(event) => {
              event.stopPropagation();
              document.body.style.cursor = 'pointer';
            }}
            onPointerOut={() => {
              document.body.style.cursor = 'default';
            }}
          >
          {/* 正面 */}
          <group position={[0, 0, 0.015]}>
            <mesh geometry={photoGeometry} scale={[photoWidth, photoHeight, 1]}>
              <meshStandardMaterial
                map={textures[obj.textureIndex]}
                roughness={0.5} metalness={0}
                emissive={CONFIG.colors.white} emissiveMap={textures[obj.textureIndex]} emissiveIntensity={1.0}
                side={THREE.FrontSide}
              />
            </mesh>
            <mesh geometry={borderGeometry} position={[0, -0.15, -0.01]}>
              <meshStandardMaterial color={obj.borderColor} roughness={0.9} metalness={0} side={THREE.FrontSide} />
            </mesh>
          </group>
          {/* 背面 */}
          <group position={[0, 0, -0.015]} rotation={[0, Math.PI, 0]}>
            <mesh geometry={photoGeometry} scale={[photoWidth, photoHeight, 1]}>
              <meshStandardMaterial
                map={textures[obj.textureIndex]}
                roughness={0.5} metalness={0}
                emissive={CONFIG.colors.white} emissiveMap={textures[obj.textureIndex]} emissiveIntensity={1.0}
                side={THREE.FrontSide}
              />
            </mesh>
            <mesh geometry={borderGeometry} position={[0, -0.15, -0.01]}>
              <meshStandardMaterial color={obj.borderColor} roughness={0.9} metalness={0} side={THREE.FrontSide} />
            </mesh>
          </group>
          </group>
        );
      })}
    </group>
  );
};

// --- Component: Christmas Elements ---
const ChristmasElements = ({ state }: { state: 'CHAOS' | 'FORMED' }) => {
  const count = CONFIG.counts.elements;
  const groupRef = useRef<THREE.Group>(null);

  const boxGeometry = useMemo(() => new THREE.BoxGeometry(0.8, 0.8, 0.8), []);
  const sphereGeometry = useMemo(() => new THREE.SphereGeometry(0.5, 16, 16), []);
  const caneGeometry = useMemo(() => new THREE.CylinderGeometry(0.15, 0.15, 1.2, 8), []);

  const data = useMemo(() => {
    return new Array(count).fill(0).map(() => {
      const chaosPos = new THREE.Vector3((Math.random()-0.5)*60, (Math.random()-0.5)*60, (Math.random()-0.5)*60);
      const h = CONFIG.tree.height;
      const y = (Math.random() * h) - (h / 2);
      const rBase = CONFIG.tree.radius;
      const currentRadius = (rBase * (1 - (y + (h/2)) / h)) * 0.95;
      const theta = Math.random() * Math.PI * 2;

      const targetPos = new THREE.Vector3(currentRadius * Math.cos(theta), y, currentRadius * Math.sin(theta));

      const type = Math.floor(Math.random() * 3);
      let color; let scale = 1;
      if (type === 0) { color = CONFIG.colors.giftColors[Math.floor(Math.random() * CONFIG.colors.giftColors.length)]; scale = 0.8 + Math.random() * 0.4; }
      else if (type === 1) { color = CONFIG.colors.giftColors[Math.floor(Math.random() * CONFIG.colors.giftColors.length)]; scale = 0.6 + Math.random() * 0.4; }
      else { color = Math.random() > 0.5 ? CONFIG.colors.red : CONFIG.colors.white; scale = 0.7 + Math.random() * 0.3; }

      const rotationSpeed = { x: (Math.random()-0.5)*2.0, y: (Math.random()-0.5)*2.0, z: (Math.random()-0.5)*2.0 };
      return { type, chaosPos, targetPos, color, scale, currentPos: chaosPos.clone(), chaosRotation: new THREE.Euler(Math.random()*Math.PI, Math.random()*Math.PI, Math.random()*Math.PI), rotationSpeed };
    });
  }, [count]);

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    const isFormed = state === 'FORMED';
    groupRef.current.children.forEach((child, i) => {
      const mesh = child as THREE.Mesh;
      const objData = data[i];
      const target = isFormed ? objData.targetPos : objData.chaosPos;
      objData.currentPos.lerp(target, delta * 1.5);
      mesh.position.copy(objData.currentPos);
      mesh.rotation.x += delta * objData.rotationSpeed.x; mesh.rotation.y += delta * objData.rotationSpeed.y; mesh.rotation.z += delta * objData.rotationSpeed.z;
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((obj, i) => {
        let geometry; if (obj.type === 0) geometry = boxGeometry; else if (obj.type === 1) geometry = sphereGeometry; else geometry = caneGeometry;
        return ( <mesh key={i} scale={[obj.scale, obj.scale, obj.scale]} geometry={geometry} rotation={obj.chaosRotation}>
          <meshStandardMaterial color={obj.color} roughness={0.3} metalness={0.4} emissive={obj.color} emissiveIntensity={0.2} />
        </mesh> )})}
    </group>
  );
};

// --- Component: Fairy Lights ---
const FairyLights = ({ state }: { state: 'CHAOS' | 'FORMED' }) => {
  const count = CONFIG.counts.lights;
  const groupRef = useRef<THREE.Group>(null);
  const geometry = useMemo(() => new THREE.SphereGeometry(0.8, 8, 8), []);

  const data = useMemo(() => {
    return new Array(count).fill(0).map(() => {
      const chaosPos = new THREE.Vector3((Math.random()-0.5)*60, (Math.random()-0.5)*60, (Math.random()-0.5)*60);
      const h = CONFIG.tree.height; const y = (Math.random() * h) - (h / 2); const rBase = CONFIG.tree.radius;
      const currentRadius = (rBase * (1 - (y + (h/2)) / h)) + 0.3; const theta = Math.random() * Math.PI * 2;
      const targetPos = new THREE.Vector3(currentRadius * Math.cos(theta), y, currentRadius * Math.sin(theta));
      const color = CONFIG.colors.lights[Math.floor(Math.random() * CONFIG.colors.lights.length)];
      const speed = 2 + Math.random() * 3;
      return { chaosPos, targetPos, color, speed, currentPos: chaosPos.clone(), timeOffset: Math.random() * 100 };
    });
  }, [count]);

  useFrame((stateObj, delta) => {
    if (!groupRef.current) return;
    const isFormed = state === 'FORMED';
    const time = stateObj.clock.elapsedTime;
    groupRef.current.children.forEach((child, i) => {
      const objData = data[i];
      const target = isFormed ? objData.targetPos : objData.chaosPos;
      objData.currentPos.lerp(target, delta * 2.0);
      const mesh = child as THREE.Mesh;
      mesh.position.copy(objData.currentPos);
      const intensity = (Math.sin(time * objData.speed + objData.timeOffset) + 1) / 2;
      if (mesh.material) { (mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = isFormed ? 3 + intensity * 4 : 0; }
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((obj, i) => ( <mesh key={i} scale={[0.15, 0.15, 0.15]} geometry={geometry}>
          <meshStandardMaterial color={obj.color} emissive={obj.color} emissiveIntensity={0} toneMapped={false} />
        </mesh> ))}
    </group>
  );
};

// --- Component: Top Star (No Photo, Pure Gold 3D Star) ---
const TopStar = ({ state }: { state: 'CHAOS' | 'FORMED' }) => {
  const groupRef = useRef<THREE.Group>(null);

  const starShape = useMemo(() => {
    const shape = new THREE.Shape();
    const outerRadius = 1.3; const innerRadius = 0.7; const points = 5;
    for (let i = 0; i < points * 2; i++) {
      const radius = i % 2 === 0 ? outerRadius : innerRadius;
      const angle = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
      if (i === 0) shape.moveTo(radius * Math.cos(angle), radius * Math.sin(angle));
      else shape.lineTo(radius * Math.cos(angle), radius * Math.sin(angle));
    }
    shape.closePath();
    return shape;
  }, []);

  const starGeometry = useMemo(() => {
    return new THREE.ExtrudeGeometry(starShape, {
      depth: 0.4, // 增加一点厚度
      bevelEnabled: true, bevelThickness: 0.1, bevelSize: 0.1, bevelSegments: 3,
    });
  }, [starShape]);

  // 纯金材质
  const goldMaterial = useMemo(() => new THREE.MeshStandardMaterial({
    color: CONFIG.colors.gold,
    emissive: CONFIG.colors.gold,
    emissiveIntensity: 1.5, // 适中亮度，既发光又有质感
    roughness: 0.1,
    metalness: 1.0,
  }), []);

  useFrame((_, delta) => {
    if (groupRef.current) {
      groupRef.current.rotation.y += delta * 0.5;
      const targetScale = state === 'FORMED' ? 1 : 0;
      groupRef.current.scale.lerp(new THREE.Vector3(targetScale, targetScale, targetScale), delta * 3);
    }
  });

  return (
    <group ref={groupRef} position={[0, CONFIG.tree.height / 2 + 1.8, 0]}>
      <Float speed={2} rotationIntensity={0.2} floatIntensity={0.2}>
        <mesh geometry={starGeometry} material={goldMaterial} />
      </Float>
    </group>
  );
};

// --- Component: Particle Trunk ---
const ParticleTrunk = () => {
  const { positions, colors } = useMemo(() => {
    const count = 2400;
    const rootCount = 520;
    const height = 4.5;
    const halfHeight = height / 2;
    const trunkPositions = new Float32Array((count + rootCount) * 3);
    const trunkColors = new Float32Array((count + rootCount) * 3);
    const palette = ['#6A351A', '#8B4A22', '#A65A28', '#C67535', '#D98A44'];
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const y = Math.random() * height - halfHeight;
      const heightRatio = (y + halfHeight) / height;
      const taperRadius = THREE.MathUtils.lerp(0.82, 0.48, heightRatio);
      const rootFlare = Math.max(0, 0.16 - heightRatio) * 2.2;
      const radius = (taperRadius + rootFlare) * (0.72 + Math.random() * 0.28);
      const angle = Math.random() * Math.PI * 2;
      const offset = i * 3;

      trunkPositions[offset] = Math.cos(angle) * radius;
      trunkPositions[offset + 1] = y;
      trunkPositions[offset + 2] = Math.sin(angle) * radius;

      color.set(palette[Math.floor(Math.random() * palette.length)]);
      color.offsetHSL(0, 0, (Math.random() - 0.5) * 0.08);
      trunkColors[offset] = color.r;
      trunkColors[offset + 1] = color.g;
      trunkColors[offset + 2] = color.b;
    }

    for (let i = 0; i < rootCount; i++) {
      const index = count + i;
      const offset = index * 3;
      const angle = Math.random() * Math.PI * 2;
      const radius = 0.7 + Math.random() * 1.05;

      trunkPositions[offset] = Math.cos(angle) * radius;
      trunkPositions[offset + 1] = -halfHeight - Math.random() * 0.45;
      trunkPositions[offset + 2] = Math.sin(angle) * radius;

      color.set(palette[Math.floor(Math.random() * 3)]);
      color.offsetHSL(0, 0, (Math.random() - 0.5) * 0.06);
      trunkColors[offset] = color.r;
      trunkColors[offset + 1] = color.g;
      trunkColors[offset + 2] = color.b;
    }

    return { positions: trunkPositions, colors: trunkColors };
  }, []);

  return (
    <points position={[0, -12.35, 1.1]} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-color" args={[colors, 3]} />
      </bufferGeometry>
      <pointsMaterial
        vertexColors
        size={0.13}
        sizeAttenuation
        transparent
        opacity={0.96}
        depthWrite={false}
        toneMapped={false}
      />
    </points>
  );
};

// --- Component: Slow Falling Snow ---
const Snowfall = () => {
  const materialRef = useRef<THREE.ShaderMaterial>(null);
  const { positions, speeds, phases, sizes, pixelRatio } = useMemo(() => {
    const count = 1100;
    const snowPositions = new Float32Array(count * 3);
    const snowSpeeds = new Float32Array(count);
    const snowPhases = new Float32Array(count);
    const snowSizes = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const offset = i * 3;
      snowPositions[offset] = (Math.random() - 0.5) * 72;
      snowPositions[offset + 1] = Math.random() * 48 - 18;
      snowPositions[offset + 2] = Math.random() * 65 - 25;
      snowSpeeds[i] = 0.32 + Math.random() * 0.48;
      snowPhases[i] = Math.random() * Math.PI * 2;
      snowSizes[i] = 0.7 + Math.random() * 1.7;
    }

    return {
      positions: snowPositions,
      speeds: snowSpeeds,
      phases: snowPhases,
      sizes: snowSizes,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2)
    };
  }, []);

  useFrame(({ clock }) => {
    if (!materialRef.current) return;
    materialRef.current.uniforms.uTime.value = clock.elapsedTime;
    materialRef.current.uniforms.uPixelRatio.value = pixelRatio;
  });

  return (
    <points frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aSpeed" args={[speeds, 1]} />
        <bufferAttribute attach="attributes-aPhase" args={[phases, 1]} />
        <bufferAttribute attach="attributes-aSize" args={[sizes, 1]} />
      </bufferGeometry>
      {/* @ts-expect-error React Three Fiber's custom snow material ref is not recognized by JSX types. */}
      <snowMaterial
        ref={materialRef}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
};

// --- Component: Particle Greeting ---
const ParticleGreeting = () => {
  const groupRef = useRef<THREE.Group>(null);
  const geometry = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 220;
    const context = canvas.getContext('2d');
    if (!context) return null;

    const message = 'Merry Christmas!';
    const initials = 'YYX';
    const fontFamily = 'Georgia, "Times New Roman", serif';
    const fontSize = 94;
    const heartSize = 104;
    const gap = 28;

    context.textBaseline = 'middle';
    context.font = `700 ${fontSize}px ${fontFamily}`;
    const messageWidth = context.measureText(message).width;
    context.font = `700 ${fontSize}px ${fontFamily}`;
    const initialsWidth = context.measureText(initials).width;
    const totalWidth = messageWidth + gap + heartSize + gap + initialsWidth;
    const startX = (canvas.width - totalWidth) / 2;
    const centerY = canvas.height / 2 + 3;

    context.fillStyle = '#FFF4DE';
    context.font = `700 ${fontSize}px ${fontFamily}`;
    context.fillText(message, startX, centerY);

    const heartX = startX + messageWidth + gap + heartSize / 2;
    context.save();
    context.translate(heartX, centerY + 1);
    context.scale(heartSize / 100, heartSize / 100);
    context.beginPath();
    context.moveTo(0, 34);
    context.bezierCurveTo(-10, 20, -52, -5, -52, -31);
    context.bezierCurveTo(-52, -55, -21, -64, 0, -38);
    context.bezierCurveTo(21, -64, 52, -55, 52, -31);
    context.bezierCurveTo(52, -5, 10, 20, 0, 34);
    context.closePath();
    context.fillStyle = '#FF4FA3';
    context.fill();
    context.restore();

    context.textAlign = 'left';
    context.fillStyle = '#FFD1E8';
    context.font = `700 ${fontSize}px ${fontFamily}`;
    context.fillText(initials, startX + messageWidth + gap + heartSize + gap, centerY);

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const textPositions: number[] = [];
    const textColors: number[] = [];
    const step = 3;
    const worldWidth = 19.2;
    const scale = worldWidth / canvas.width;

    for (let y = 0; y < canvas.height; y += step) {
      for (let x = 0; x < canvas.width; x += step) {
        const index = (y * canvas.width + x) * 4;
        if (pixels[index + 3] < 90) continue;

        const position = [
          (x - canvas.width / 2) * scale + (Math.random() - 0.5) * 0.025,
          (canvas.height / 2 - y) * scale + (Math.random() - 0.5) * 0.025,
          (Math.random() - 0.5) * 0.08
        ];
        const isPinkHeart =
          pixels[index] > 200 &&
          pixels[index + 1] < 160 &&
          pixels[index + 2] > 110;

        if (isPinkHeart) continue;

        textPositions.push(...position);
        textColors.push(
          Math.min(1, (pixels[index] / 255) * 1.2),
          Math.min(1, (pixels[index + 1] / 255) * 1.2),
          Math.min(1, (pixels[index + 2] / 255) * 1.2)
        );
      }
    }

    const textGeometry = new THREE.BufferGeometry();
    textGeometry.setAttribute('position', new THREE.Float32BufferAttribute(textPositions, 3));
    textGeometry.setAttribute('color', new THREE.Float32BufferAttribute(textColors, 3));

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = 240;
    maskCanvas.height = 240;
    const maskContext = maskCanvas.getContext('2d');
    if (!maskContext) return null;
    maskContext.translate(120, 118);
    maskContext.scale(1.85, 1.85);
    maskContext.beginPath();
    maskContext.moveTo(0, 34);
    maskContext.bezierCurveTo(-10, 20, -52, -5, -52, -31);
    maskContext.bezierCurveTo(-52, -55, -21, -64, 0, -38);
    maskContext.bezierCurveTo(21, -64, 52, -55, 52, -31);
    maskContext.bezierCurveTo(52, -5, 10, 20, 0, 34);
    maskContext.closePath();
    maskContext.fillStyle = '#FFFFFF';
    maskContext.fill();
    const maskPixels = maskContext.getImageData(0, 0, 240, 240).data;

    const heartCanvas = document.createElement('canvas');
    heartCanvas.width = 240;
    heartCanvas.height = 240;
    const heartContext = heartCanvas.getContext('2d');
    if (!heartContext) return null;
    heartContext.globalCompositeOperation = 'lighter';
    const pinkColors = ['#FF4FA3', '#FF8FD0', '#FFD1E8'];
    for (let y = 4; y < 236; y += 4) {
      for (let x = 4; x < 236; x += 4) {
        if (maskPixels[(y * 240 + x) * 4 + 3] < 110) continue;
        const radius = 0.8 + Math.random() * 1.5;
        heartContext.fillStyle = pinkColors[Math.floor(Math.random() * pinkColors.length)];
        heartContext.shadowColor = '#FF4FA3';
        heartContext.shadowBlur = 5;
        heartContext.beginPath();
        heartContext.arc(
          x + (Math.random() - 0.5) * 2,
          y + (Math.random() - 0.5) * 2,
          radius,
          0,
          Math.PI * 2
        );
        heartContext.fill();
      }
    }
    const heartTexture = new THREE.CanvasTexture(heartCanvas);
    heartTexture.colorSpace = THREE.SRGBColorSpace;
    heartTexture.needsUpdate = true;

    return {
      textGeometry,
      heartTexture,
      heartX: (heartX - canvas.width / 2) * scale
    };
  }, []);

  useEffect(() => () => geometry?.heartTexture.dispose(), [geometry]);

  useFrame(({ clock }) => {
    if (!groupRef.current) return;
    const time = clock.elapsedTime;
    groupRef.current.position.y = 13.3 + Math.sin(time * 0.7) * 0.12;
    groupRef.current.rotation.z = Math.sin(time * 0.35) * 0.006;
  });

  if (!geometry) return null;

  return (
    <group ref={groupRef} position={[0, 13.3, 2]}>
      <points geometry={geometry.textGeometry}>
        <pointsMaterial
          vertexColors
          size={0.13}
          transparent
          opacity={0.96}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </points>
      <sprite position={[geometry.heartX, 0.02, 0.12]} scale={[1.75, 1.75, 1]}>
        <spriteMaterial
          map={geometry.heartTexture}
          transparent
          opacity={1}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </sprite>
    </group>
  );
};

const ParticleHeartBurst = () => {
  const materialRef = useRef<THREE.ShaderMaterial>(null);
  const elapsedRef = useRef(0);
  const geometry = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 220;
    const context = canvas.getContext('2d');
    if (!context) return null;

    context.translate(120, 108);
    context.scale(1.82, 1.82);
    context.beginPath();
    context.moveTo(0, 34);
    context.bezierCurveTo(-10, 20, -52, -5, -52, -31);
    context.bezierCurveTo(-52, -55, -21, -64, 0, -38);
    context.bezierCurveTo(21, -64, 52, -55, 52, -31);
    context.bezierCurveTo(52, -5, 10, 20, 0, 34);
    context.closePath();
    context.fillStyle = '#FFFFFF';
    context.fill();

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const targets: number[] = [];
    const starts: number[] = [];
    const phases: number[] = [];
    const sizes: number[] = [];
    const step = 4;
    const worldWidth = 5.4;
    const scale = worldWidth / canvas.width;

    for (let y = 0; y < canvas.height; y += step) {
      for (let x = 0; x < canvas.width; x += step) {
        if (pixels[(y * canvas.width + x) * 4 + 3] < 100) continue;

        const targetX = (x - canvas.width / 2) * scale;
        const targetY = (canvas.height / 2 - y) * scale;
        targets.push(targetX, targetY, (Math.random() - 0.5) * 0.18);
        starts.push(
          targetX + (Math.random() - 0.5) * 10,
          targetY + (Math.random() - 0.5) * 9,
          (Math.random() - 0.5) * 5
        );
        phases.push(Math.random() * Math.PI * 2);
        sizes.push(0.75 + Math.random() * 1.65);
      }
    }

    const result = new THREE.BufferGeometry();
    result.setAttribute('position', new THREE.Float32BufferAttribute(targets, 3));
    result.setAttribute('aStart', new THREE.Float32BufferAttribute(starts, 3));
    result.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
    result.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
    return result;
  }, []);

  useFrame(({ clock }, delta) => {
    if (!materialRef.current) return;
    elapsedRef.current += delta;
    materialRef.current.uniforms.uTime.value = clock.elapsedTime;
    materialRef.current.uniforms.uProgress.value = THREE.MathUtils.smoothstep(
      elapsedRef.current,
      0,
      1.15
    );
    materialRef.current.uniforms.uOpacity.value =
      elapsedRef.current < 3.25
        ? 1
        : Math.max(0, 1 - (elapsedRef.current - 3.25) / 0.9);
  });

  if (!geometry) return null;

  return (
    <points position={[0, 7.4, 6]} renderOrder={5} frustumCulled={false}>
      <primitive object={geometry} attach="geometry" />
      {/* @ts-expect-error React Three Fiber's custom heart material ref is not recognized by JSX types. */}
      <heartBurstMaterial
        ref={materialRef}
        transparent
        depthTest={false}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
};

// --- Main Scene Experience ---
const Experience = ({
  sceneState,
  rotationSpeed,
  interactionEnabled,
  onPhotoClick,
  photoUrls,
  heartBurstKey
}: {
  sceneState: 'CHAOS' | 'FORMED';
  rotationSpeed: number;
  interactionEnabled: boolean;
  onPhotoClick: (index: number) => void;
  photoUrls: string[];
  heartBurstKey: number;
}) => {
  const controlsRef = useRef<ElementRef<typeof OrbitControls>>(null);
  useFrame(() => {
    if (controlsRef.current && interactionEnabled) {
      controlsRef.current.setAzimuthalAngle(controlsRef.current.getAzimuthalAngle() + rotationSpeed);
      controlsRef.current.update();
    }
  });

  return (
    <>
      <PerspectiveCamera makeDefault position={[0, 8, 60]} fov={45} />
      <OrbitControls ref={controlsRef} enabled={interactionEnabled} enablePan={false} enableZoom={true} minDistance={30} maxDistance={120} autoRotate={interactionEnabled && rotationSpeed === 0 && sceneState === 'FORMED'} autoRotateSpeed={0.3} maxPolarAngle={Math.PI / 1.7} />

      <color attach="background" args={['#000300']} />
      <Stars radius={100} depth={50} count={5000} factor={4} saturation={0} fade speed={1} />
      <Snowfall />
      <ambientLight intensity={0.4} color="#003311" />
      <pointLight position={[30, 30, 30]} intensity={100} color={CONFIG.colors.warmLight} />
      <pointLight position={[-30, 10, -30]} intensity={50} color={CONFIG.colors.gold} />
      <pointLight position={[0, -20, 10]} intensity={30} color="#ffffff" />

      <ParticleGreeting />
      {heartBurstKey > 0 && <ParticleHeartBurst key={heartBurstKey} />}

      <group position={[0, -3.4, 0]}>
        <ParticleTrunk />
        <Foliage state={sceneState} />
        <Suspense fallback={null}>
           {photoUrls.length > 0 && (
             <PhotoOrnaments state={sceneState} onPhotoClick={onPhotoClick} photoUrls={photoUrls} />
           )}
           <ChristmasElements state={sceneState} />
           <FairyLights state={sceneState} />
           <TopStar state={sceneState} />
        </Suspense>
        <Sparkles count={600} scale={50} size={8} speed={0.4} opacity={0.4} color={CONFIG.colors.silver} />
      </group>

      <EffectComposer>
        <Bloom luminanceThreshold={0.8} luminanceSmoothing={0.1} intensity={1.5} radius={0.5} mipmapBlur />
        <Vignette eskil={false} offset={0.1} darkness={1.2} />
      </EffectComposer>
    </>
  );
};

type HandLandmark = {
  x: number;
  y: number;
  z: number;
};

const landmarkDistance = (first: HandLandmark, second: HandLandmark) => {
  return Math.hypot(first.x - second.x, first.y - second.y);
};

const isOkHandSign = (landmarks: HandLandmark[]) => {
  if (landmarks.length < 21) return false;

  const palmSize = landmarkDistance(landmarks[0], landmarks[9]);
  if (palmSize < 0.001) return false;

  const thumbIndexGap = landmarkDistance(landmarks[4], landmarks[8]) / palmSize;
  const middleExtended =
    landmarkDistance(landmarks[12], landmarks[0]) >
    landmarkDistance(landmarks[10], landmarks[0]) * 1.08;
  const ringExtended =
    landmarkDistance(landmarks[16], landmarks[0]) >
    landmarkDistance(landmarks[14], landmarks[0]) * 1.08;
  const pinkyExtended =
    landmarkDistance(landmarks[20], landmarks[0]) >
    landmarkDistance(landmarks[18], landmarks[0]) * 1.08;

  return thumbIndexGap < 0.36 && middleExtended && ringExtended && pinkyExtended;
};

const isFingerHeartGesture = (landmarks: HandLandmark[]) => {
  if (landmarks.length < 21) return false;

  const palmSize = landmarkDistance(landmarks[0], landmarks[9]);
  if (palmSize < 0.001) return false;

  const thumbIndexGap = landmarkDistance(landmarks[4], landmarks[8]) / palmSize;
  const indexExtended =
    landmarkDistance(landmarks[8], landmarks[0]) >
    landmarkDistance(landmarks[6], landmarks[0]) * 1.02;
  const middleFolded =
    landmarkDistance(landmarks[12], landmarks[0]) <
    landmarkDistance(landmarks[10], landmarks[0]) * 1.03;
  const ringFolded =
    landmarkDistance(landmarks[16], landmarks[0]) <
    landmarkDistance(landmarks[14], landmarks[0]) * 1.03;
  const pinkyFolded =
    landmarkDistance(landmarks[20], landmarks[0]) <
    landmarkDistance(landmarks[18], landmarks[0]) * 1.03;

  return thumbIndexGap < 0.42 && indexExtended && middleFolded && ringFolded && pinkyFolded;
};

type GestureControllerProps = {
  onGesture: (state: 'CHAOS' | 'FORMED') => void;
  onMove: (speed: number) => void;
  onStatus: (status: string) => void;
  onRandomPhoto: () => void;
  onOkRelease: () => void;
  onFingerHeart: () => void;
  debugMode: boolean;
};

// --- Gesture Controller ---
const GestureController = ({
  onGesture,
  onMove,
  onStatus,
  onRandomPhoto,
  onOkRelease,
  onFingerHeart,
  debugMode
}: GestureControllerProps) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let gestureRecognizer: GestureRecognizer;
    let requestRef: number;
    let okWasDetected = false;
    let okHoldStartedAt = 0;
    let okTriggered = false;
    let fingerHeartWasDetected = false;
    let fingerHeartStartedAt = 0;
    let fingerHeartTriggered = false;

    const setup = async () => {
      onStatus("DOWNLOADING AI...");
      try {
        const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm");
        gestureRecognizer = await GestureRecognizer.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
            delegate: "GPU"
          },
          runningMode: "VIDEO",
          numHands: 1
        });
        onStatus("REQUESTING CAMERA...");
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ video: true });
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            videoRef.current.play();
            onStatus("AI READY: SHOW HAND");
            predictWebcam();
          }
        } else {
            onStatus("ERROR: CAMERA PERMISSION DENIED");
        }
      } catch (err: unknown) {
        onStatus(`ERROR: ${err instanceof Error ? err.message : 'MODEL FAILED'}`);
      }
    };

    const predictWebcam = () => {
      if (gestureRecognizer && videoRef.current && canvasRef.current) {
        if (videoRef.current.videoWidth > 0) {
            const results = gestureRecognizer.recognizeForVideo(videoRef.current, Date.now());
            const ctx = canvasRef.current.getContext("2d");
            if (ctx && debugMode) {
                ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
                canvasRef.current.width = videoRef.current.videoWidth; canvasRef.current.height = videoRef.current.videoHeight;
                if (results.landmarks) for (const landmarks of results.landmarks) {
                        const drawingUtils = new DrawingUtils(ctx);
                        drawingUtils.drawConnectors(landmarks, GestureRecognizer.HAND_CONNECTIONS, { color: "#FFD700", lineWidth: 2 });
                        drawingUtils.drawLandmarks(landmarks, { color: "#FF0000", lineWidth: 1 });
                }
            } else if (ctx && !debugMode) ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);

            if (results.gestures.length > 0) {
              const name = results.gestures[0][0].categoryName; const score = results.gestures[0][0].score;
              if (score > 0.4) {
                 if (name === "Open_Palm") onGesture("CHAOS"); if (name === "Closed_Fist") onGesture("FORMED");
                 if (debugMode) onStatus(`DETECTED: ${name}`);
              }
            }

            if (results.landmarks.length > 0) {
              const hand = results.landmarks[0];
              const now = performance.now();
              const okDetected = isOkHandSign(hand);
              const fingerHeartDetected = isFingerHeartGesture(hand);

              if (okDetected) {
                fingerHeartWasDetected = false;
                fingerHeartStartedAt = 0;
                fingerHeartTriggered = false;
                if (!okWasDetected) {
                  okWasDetected = true;
                  okHoldStartedAt = now;
                  okTriggered = false;
                }

                const heldLongEnough = now - okHoldStartedAt >= 180;
                if (!okTriggered && heldLongEnough) {
                  onRandomPhoto();
                  okTriggered = true;
                }
                onMove(0);
              } else if (fingerHeartDetected) {
                if (okWasDetected) onOkRelease();
                okWasDetected = false;
                okHoldStartedAt = 0;
                okTriggered = false;

                if (!fingerHeartWasDetected) {
                  fingerHeartWasDetected = true;
                  fingerHeartStartedAt = now;
                  fingerHeartTriggered = false;
                }

                if (!fingerHeartTriggered && now - fingerHeartStartedAt >= 180) {
                  onFingerHeart();
                  fingerHeartTriggered = true;
                }
                onMove(0);
              } else {
                if (okWasDetected) onOkRelease();
                okWasDetected = false;
                okHoldStartedAt = 0;
                okTriggered = false;
                fingerHeartWasDetected = false;
                fingerHeartStartedAt = 0;
                fingerHeartTriggered = false;
                const speed = (0.5 - hand[0].x) * 0.15;
                onMove(Math.abs(speed) > 0.01 ? speed : 0);
              }
            } else {
              if (okWasDetected) onOkRelease();
              okWasDetected = false;
              okHoldStartedAt = 0;
              okTriggered = false;
              fingerHeartWasDetected = false;
              fingerHeartStartedAt = 0;
              fingerHeartTriggered = false;
              onMove(0);
              if (debugMode) onStatus("AI READY: NO HAND");
            }
        }
        requestRef = requestAnimationFrame(predictWebcam);
      }
    };
    setup();
    return () => cancelAnimationFrame(requestRef);
  }, [debugMode, onFingerHeart, onGesture, onMove, onOkRelease, onRandomPhoto, onStatus]);

  return (
    <>
      <video ref={videoRef} style={{ opacity: debugMode ? 0.6 : 0, position: 'fixed', top: 0, right: 0, width: debugMode ? '320px' : '1px', zIndex: debugMode ? 100 : -1, pointerEvents: 'none', transform: 'scaleX(-1)' }} playsInline muted autoPlay />
      <canvas ref={canvasRef} style={{ position: 'fixed', top: 0, right: 0, width: debugMode ? '320px' : '1px', height: debugMode ? 'auto' : '1px', zIndex: debugMode ? 101 : -1, pointerEvents: 'none', transform: 'scaleX(-1)' }} />
    </>
  );
};

// --- App Entry ---
export default function GrandTreeApp() {
  const [sceneState, setSceneState] = useState<'CHAOS' | 'FORMED'>('FORMED');
  const [rotationSpeed, setRotationSpeed] = useState(0);
  const [, setAiStatus] = useState("INITIALIZING...");
  const [selectedPhotoIndex, setSelectedPhotoIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const openedByOkGestureRef = useRef(false);
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [password, setPassword] = useState('');
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [heartBurstKey, setHeartBurstKey] = useState(0);
  const photoUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    const audio = new Audio(`${import.meta.env.BASE_URL}music/background.mp3`);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0.38;
    let disposed = false;

    const removeInteractionListeners = () => {
      window.removeEventListener('pointerdown', startOnInteraction);
      window.removeEventListener('touchstart', startOnInteraction);
      window.removeEventListener('keydown', startOnInteraction);
    };

    const tryPlay = async () => {
      if (disposed) return;
      try {
        await audio.play();
        removeInteractionListeners();
      } catch {
        // Mobile browsers may require the first user gesture before audible playback.
      }
    };

    const startOnInteraction = () => {
      void tryPlay();
    };

    window.addEventListener('pointerdown', startOnInteraction);
    window.addEventListener('touchstart', startOnInteraction);
    window.addEventListener('keydown', startOnInteraction);
    void tryPlay();

    return () => {
      disposed = true;
      removeInteractionListeners();
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    };
  }, []);

  useEffect(() => {
    photoUrlsRef.current = photoUrls;
    return () => {
      photoUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [photoUrls]);

  useEffect(() => {
    void getEncryptedManifest()
      .then((manifest) => getEncryptedBundle(manifest.bundleId))
      .catch(() => {});
  }, []);

  const triggerHeartBurst = useCallback(() => {
    setHeartBurstKey((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const handler = () => triggerHeartBurst();
    window.addEventListener('yyx-heart-burst', handler);
    return () => window.removeEventListener('yyx-heart-burst', handler);
  }, [triggerHeartBurst]);

  const openRandomPhoto = useCallback(() => {
    if (photoUrlsRef.current.length === 0) return;
    openedByOkGestureRef.current = true;
    setSelectedPhotoIndex(Math.floor(Math.random() * photoUrlsRef.current.length));
    setLightboxOpen(true);
  }, []);

  const closePhotoFromOkRelease = useCallback(() => {
    if (!openedByOkGestureRef.current) return;
    openedByOkGestureRef.current = false;
    setLightboxOpen(false);
  }, []);

  const handleUnlock = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!password || isUnlocking) return;

    setIsUnlocking(true);
    setUnlockError('');
    try {
      const manifest = await getEncryptedManifest();
      if (manifest.algorithm !== 'AES-256-GCM') {
        throw new Error('Unsupported encryption format');
      }
      const decryptedUrls = await decryptPhotos(password, manifest);
      setPhotoUrls(decryptedUrls);
      setPassword('');
    } catch {
      setUnlockError('密码错误，或照片数据无法解密。');
    } finally {
      setIsUnlocking(false);
    }
  }, [isUnlocking, password]);

  const photoSlides = useMemo(() => {
    return photoUrls.map((src, index) => ({
      src,
      alt: `YYX memory ${index + 1}`
    }));
  }, [photoUrls]);

  const closeLightbox = useCallback(() => {
    openedByOkGestureRef.current = false;
    setLightboxOpen(false);
  }, []);

  return (
    <div style={{ width: '100vw', height: '100vh', backgroundColor: '#000', position: 'relative', overflow: 'hidden' }}>
      <div style={{ width: '100%', height: '100%', position: 'absolute', top: 0, left: 0, zIndex: 1 }}>
        <Canvas dpr={[1, 2]} gl={{ toneMapping: THREE.ReinhardToneMapping }} shadows>
            <Experience
              sceneState={sceneState}
              rotationSpeed={rotationSpeed}
              interactionEnabled={photoUrls.length > 0 && !lightboxOpen}
              photoUrls={photoUrls}
              heartBurstKey={heartBurstKey}
              onPhotoClick={(index) => {
                openedByOkGestureRef.current = false;
                setSelectedPhotoIndex(index);
                setLightboxOpen(true);
              }}
            />
        </Canvas>
      </div>
      {photoUrls.length > 0 && (
        <GestureController
          onGesture={setSceneState}
          onMove={setRotationSpeed}
          onStatus={setAiStatus}
          onRandomPhoto={openRandomPhoto}
          onOkRelease={closePhotoFromOkRelease}
          onFingerHeart={triggerHeartBurst}
          debugMode={false}
        />
      )}
      {photoUrls.length === 0 && (
        <div className="unlock-overlay">
          <form className="unlock-card" onSubmit={handleUnlock}>
            <div className="unlock-eyebrow">PRIVATE MEMORIES</div>
            <h1>Merry Christmas</h1>
            <p>输入照片访问密码后查看 YYX 的圣诞回忆。</p>
            <label className="unlock-field">
              <span>访问密码</span>
              <input
                autoFocus
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-label="照片访问密码"
              />
            </label>
            {unlockError && <div className="unlock-error">{unlockError}</div>}
            <button className="unlock-button" type="submit" disabled={isUnlocking || !password}>
              {isUnlocking ? '正在解密...' : '查看照片'}
            </button>
          </form>
        </div>
      )}
      {photoUrls.length > 0 && (
        <Lightbox
          open={lightboxOpen}
          close={closeLightbox}
          index={selectedPhotoIndex}
          slides={photoSlides}
          plugins={LIGHTBOX_PLUGINS}
          on={{
            view: ({ index }) => setSelectedPhotoIndex(index)
          }}
          animation={{ fade: 250, swipe: 250, zoom: 250 }}
          carousel={{ padding: 0, spacing: 0, imageFit: 'contain' }}
          controller={{
            closeOnBackdropClick: true,
            closeOnPullDown: true,
            closeOnPullUp: true
          }}
          zoom={{
            maxZoomPixelRatio: 4,
            scrollToZoom: true,
            doubleClickMaxStops: 2
          }}
          styles={{
            container: { backgroundColor: 'rgba(0, 0, 0, 0.96)' }
          }}
        />
      )}
    </div>
  );
}
