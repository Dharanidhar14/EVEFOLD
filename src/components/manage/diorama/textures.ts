import * as THREE from "three";
import { mulberry32 } from "@/lib/world";

export interface PaperTextureBundle {
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  dispose: () => void;
}

export interface DioramaTextures {
  paper: PaperTextureBundle;
  contactShadow: THREE.CanvasTexture;
  hoverRing: THREE.CanvasTexture;
  glow: THREE.CanvasTexture;
  dispose: () => void;
}

function createCanvas(size: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
} {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return { canvas, ctx: canvas.getContext("2d") };
}

/**
 * Generates deterministic 256x256 matte cardstock bump & roughness maps
 * for procedural gift boxes (subtle fibrous weave, no external assets).
 */
export function createPaperMaps(seed = 1337): PaperTextureBundle {
  const size = 256;
  const rng = mulberry32(seed);

  const { canvas: bumpCanvas, ctx: bumpCtx } = createCanvas(size);
  const { canvas: roughCanvas, ctx: roughCtx } = createCanvas(size);

  if (bumpCtx && roughCtx) {
    const bumpData = bumpCtx.createImageData(size, size);
    const roughData = roughCtx.createImageData(size, size);
    const bPixels = bumpData.data;
    const rPixels = roughData.data;

    // Fine fibrous matte noise plus subtle cross-weave cardstock ribs
    for (let y = 0; y < size; y += 1) {
      const horizRib = Math.sin((y / size) * Math.PI * 64) * 0.5 + 0.5;
      for (let x = 0; x < size; x += 1) {
        const vertRib = Math.sin((x / size) * Math.PI * 64) * 0.5 + 0.5;
        const weave = (horizRib * 0.5 + vertRib * 0.5) * 14;
        const grain = (rng() - 0.5) * 34;

        const bumpVal = Math.max(
          0,
          Math.min(255, Math.round(128 + weave - 7 + grain))
        );
        // Keep matte cardstock roughness centered high (~0.76 - 0.90)
        const roughVal = Math.max(
          180,
          Math.min(242, Math.round(212 + (rng() - 0.5) * 26 - weave * 0.6))
        );

        const idx = (y * size + x) * 4;
        bPixels[idx] = bumpVal;
        bPixels[idx + 1] = bumpVal;
        bPixels[idx + 2] = bumpVal;
        bPixels[idx + 3] = 255;

        rPixels[idx] = roughVal;
        rPixels[idx + 1] = roughVal;
        rPixels[idx + 2] = roughVal;
        rPixels[idx + 3] = 255;
      }
    }

    bumpCtx.putImageData(bumpData, 0, 0);
    roughCtx.putImageData(roughData, 0, 0);

    // Subtle paper fleck streaks
    bumpCtx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    bumpCtx.lineWidth = 1;
    for (let i = 0; i < 160; i += 1) {
      const sx = rng() * size;
      const sy = rng() * size;
      const len = 4 + rng() * 14;
      const ang = rng() * Math.PI * 2;
      bumpCtx.beginPath();
      bumpCtx.moveTo(sx, sy);
      bumpCtx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
      bumpCtx.stroke();
    }
  }

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 2);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(2, 2);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.needsUpdate = true;

  return {
    bumpMap,
    roughnessMap,
    dispose: () => {
      bumpMap.dispose();
      roughnessMap.dispose();
    },
  };
}

/**
 * Generates a 256x256 cool slate-blue soft radial contact shadow decal.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const half = size / 2;
  const { canvas, ctx } = createCanvas(size);

  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, "rgba(38, 56, 86, 0.42)");
    grad.addColorStop(0.45, "rgba(44, 65, 98, 0.28)");
    grad.addColorStop(0.75, "rgba(62, 84, 118, 0.09)");
    grad.addColorStop(1.0, "rgba(62, 84, 118, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a soft golden radial halo ring for hover/selection feedback.
 */
export function createHoverRingTexture(): THREE.CanvasTexture {
  const size = 256;
  const half = size / 2;
  const { canvas, ctx } = createCanvas(size);

  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const grad = ctx.createRadialGradient(
      half,
      half,
      half * 0.52,
      half,
      half,
      half
    );
    grad.addColorStop(0.0, "rgba(218, 178, 76, 0.0)");
    grad.addColorStop(0.42, "rgba(226, 188, 86, 0.24)");
    grad.addColorStop(0.62, "rgba(244, 210, 114, 0.92)");
    grad.addColorStop(0.76, "rgba(218, 174, 72, 0.36)");
    grad.addColorStop(1.0, "rgba(218, 174, 72, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a warm golden interior glow texture for opened gifts.
 */
export function createGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const half = size / 2;
  const { canvas, ctx } = createCanvas(size);

  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, "rgba(255, 249, 219, 1.0)");
    grad.addColorStop(0.32, "rgba(255, 218, 130, 0.72)");
    grad.addColorStop(0.68, "rgba(246, 184, 78, 0.22)");
    grad.addColorStop(1.0, "rgba(246, 184, 78, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createDioramaTextures(): DioramaTextures {
  const paper = createPaperMaps();
  const contactShadow = createContactShadowTexture();
  const hoverRing = createHoverRingTexture();
  const glow = createGlowTexture();

  return {
    paper,
    contactShadow,
    hoverRing,
    glow,
    dispose: () => {
      paper.dispose();
      contactShadow.dispose();
      hoverRing.dispose();
      glow.dispose();
    },
  };
}
