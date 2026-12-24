import React, { useEffect, useRef } from 'react';
import useStore from '../../store/useStore';

const COL_STEP = 3;
const MAX_SNOW_HEIGHT = 22;
const MAX_SNOWBALL_RADIUS = 16;
const MAX_SETTLED_BALLS = 6;

function createFlake(width, height, randomY = false) {
  // Subtle, tiny crisp snow crystals matching Anthropic's minimal style
  const radius = 0.55 + Math.random() * 0.75;
  return {
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -4 - Math.random() * 24,
    r: radius,
    vy: 0.24 + (radius / 1.3) * 0.48 + Math.random() * 0.18,
    vx: -0.10 + Math.random() * 0.20,
    swayAmp: 0.10 + Math.random() * 0.24,
    swaySpeed: 0.008 + Math.random() * 0.012,
    phase: Math.random() * Math.PI * 2,
    opacity: 0.28 + (radius / 1.3) * 0.48,
  };
}

function buildInitialSnowCols(cols) {
  const arr = new Float32Array(cols);
  for (let i = 0; i < cols; i += 1) {
    const t = i / Math.max(1, cols - 1);
    // Higher gently near left/right corners, low & understated across the middle (like Claude Code)
    const cornerSlope = Math.pow(Math.abs(t - 0.5) * 2, 2.2) * 11;
    const microWave =
      2.2 +
      Math.sin(t * Math.PI * 5.0 + 0.4) * 1.4 +
      Math.cos(t * Math.PI * 11.0 + 1.2) * 0.7;
    arr[i] = Math.max(1.5, Math.min(MAX_SNOW_HEIGHT, cornerSlope + microWave));
  }
  return arr;
}

export default function SnowOverlay() {
  const snowEnabled = useStore((s) => s.snowEnabled);
  const motionEnabled = useStore((s) => s.motionEnabled);
  const theme = useStore((s) => s.theme);
  const canvasRef = useRef(null);
  const themeRef = useRef(theme);
  const motionRef = useRef(motionEnabled);
  themeRef.current = theme;
  motionRef.current = motionEnabled;

  useEffect(() => {
    if (!snowEnabled) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let animId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let flakes = [];
    let snowCols = buildInitialSnowCols(Math.ceil(width / COL_STEP) + 1);
    let settledBalls = [];
    let activeBall = null;
    let isDraggingSnow = false;
    let lastMouseX = -9999;
    let lastMouseY = -9999;
    let mouseVx = 0;
    let mouseVy = 0;

    const getSnowHeightAt = (x) => {
      const idx = Math.max(0, Math.min(snowCols.length - 1, Math.round(x / COL_STEP)));
      return snowCols[idx] || 0;
    };

    const depositSnowAt = (x, amount) => {
      const center = Math.round(x / COL_STEP);
      const spread = 3;
      for (let d = -spread; d <= spread; d += 1) {
        const idx = center + d;
        if (idx >= 0 && idx < snowCols.length) {
          const weight = (spread + 1 - Math.abs(d)) / ((spread + 1) * (spread + 1));
          snowCols[idx] = Math.min(MAX_SNOW_HEIGHT, snowCols[idx] + amount * weight * 1.4);
        }
      }
    };

    const relaxSnowCols = () => {
      for (let i = 1; i < snowCols.length - 1; i += 1) {
        const diffL = snowCols[i] - snowCols[i - 1];
        if (diffL > 1.2) {
          const shift = (diffL - 1.2) * 0.25;
          snowCols[i] -= shift;
          snowCols[i - 1] += shift;
        }
        const diffR = snowCols[i] - snowCols[i + 1];
        if (diffR > 1.2) {
          const shift = (diffR - 1.2) * 0.25;
          snowCols[i] -= shift;
          snowCols[i + 1] += shift;
        }
      }
    };

    const cleanSnowAt = (x, y, radiusPx, pushToSides = true) => {
      let removedVolume = 0;
      const center = Math.round(x / COL_STEP);
      const colRadius = Math.max(2, Math.round(radiusPx / COL_STEP));

      for (let d = -colRadius; d <= colRadius; d += 1) {
        const idx = center + d;
        if (idx < 0 || idx >= snowCols.length) continue;
        const distNorm = Math.abs(d) / colRadius;
        const factor = Math.max(0, 1 - distNorm * distNorm);
        const curH = snowCols[idx];
        if (curH <= 0.02) continue;

        const targetMaxH = Math.max(0, height - y - radiusPx * 0.2 * factor);
        if (curH > targetMaxH) {
          const delta = (curH - targetMaxH) * (0.5 + 0.45 * factor);
          snowCols[idx] = Math.max(0, curH - delta);
          removedVolume += delta;
        }
      }

      if (removedVolume > 0.2 && pushToSides) {
        const sideOffset = colRadius + 2;
        const leftIdx = center - sideOffset;
        const rightIdx = center + sideOffset;
        if (leftIdx >= 0 && leftIdx < snowCols.length) {
          snowCols[leftIdx] = Math.min(MAX_SNOW_HEIGHT, snowCols[leftIdx] + removedVolume * 0.06);
        }
        if (rightIdx >= 0 && rightIdx < snowCols.length) {
          snowCols[rightIdx] = Math.min(MAX_SNOW_HEIGHT, snowCols[rightIdx] + removedVolume * 0.06);
        }
      }

      return removedVolume;
    };

    const resize = () => {
      const oldCols = snowCols;
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const newColCount = Math.ceil(width / COL_STEP) + 1;
      const nextCols = new Float32Array(newColCount);
      for (let i = 0; i < newColCount; i += 1) {
        const oldIdx = Math.min(oldCols.length - 1, Math.round((i / Math.max(1, newColCount - 1)) * (oldCols.length - 1)));
        nextCols[i] = oldCols[oldIdx] ?? 3;
      }
      snowCols = nextCols;

      const targetCount = Math.min(72, Math.max(36, Math.floor((width * height) / 25000)));
      if (flakes.length < targetCount) {
        while (flakes.length < targetCount) {
          flakes.push(createFlake(width, height, true));
        }
      } else if (flakes.length > targetCount) {
        flakes.length = targetCount;
      }
    };

    const onMouseDown = (e) => {
      if (e.button !== 0) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.closest('button, a, input, select, textarea, [role="button"], .modal')) {
        return;
      }
      const x = e.clientX;
      const y = e.clientY;
      const localH = getSnowHeightAt(x);
      const hitBall = settledBalls.find((b) => Math.hypot(b.x - x, b.y - y) <= b.r + 10);

      if (hitBall || y >= height - Math.max(36, localH + 18)) {
        isDraggingSnow = true;
        lastMouseX = x;
        lastMouseY = y;
        mouseVx = 0;
        mouseVy = 0;

        if (hitBall) {
          settledBalls = settledBalls.filter((b) => b !== hitBall);
          activeBall = { ...hitBall, x, y: Math.min(y, height - hitBall.r * 0.65), vx: 0, vy: 0 };
        } else {
          const scooped = cleanSnowAt(x, y, 16, false);
          const initR = Math.min(MAX_SNOWBALL_RADIUS, 3.5 + Math.sqrt(scooped) * 0.9);
          activeBall = { x, y: Math.min(y, height - Math.max(4, localH * 0.5)), r: initR, vx: 0, vy: 0 };
        }
      }
    };

    const onMouseMove = (e) => {
      const x = e.clientX;
      const y = e.clientY;
      if (lastMouseX > -9000) {
        mouseVx = x - lastMouseX;
        mouseVy = y - lastMouseY;
      }
      const distMoved = lastMouseX > -9000 ? Math.hypot(x - lastMouseX, y - lastMouseY) : 0;
      lastMouseX = x;
      lastMouseY = y;

      if (isDraggingSnow && activeBall) {
        const scoopRadius = Math.max(14, activeBall.r + 8);
        const scooped = cleanSnowAt(x, y, scoopRadius, false);
        const growth = scooped * 0.22 + (y >= height - 42 ? Math.min(0.28, distMoved * 0.01) : 0);
        activeBall.r = Math.min(MAX_SNOWBALL_RADIUS, activeBall.r + growth);
        activeBall.x = x;
        activeBall.y = Math.min(y, height - activeBall.r * 0.6);
        return;
      }

      // Sweep / clean snow smoothly with the pointer
      const localH = getSnowHeightAt(x);
      if (localH > 0.2 && y >= height - localH - 12 && distMoved > 1) {
        cleanSnowAt(x, y, 18, true);
      }
    };

    const onMouseUp = () => {
      if (!isDraggingSnow || !activeBall) return;
      isDraggingSnow = false;
      if (activeBall.r >= 4) {
        settledBalls.push({
          x: activeBall.x,
          y: activeBall.y,
          r: activeBall.r,
          vx: Math.max(-5, Math.min(5, mouseVx * 0.3)),
          vy: Math.max(-5, Math.min(3, mouseVy * 0.3 - 0.6)),
        });
        if (settledBalls.length > MAX_SETTLED_BALLS) {
          settledBalls.shift();
        }
      }
      activeBall = null;
    };

    const onDoubleClick = (e) => {
      const hitBall = settledBalls.find((b) => Math.hypot(b.x - e.clientX, b.y - e.clientY) <= b.r + 8);
      if (hitBall) {
        settledBalls = settledBalls.filter((b) => b !== hitBall);
      }
    };

    const drawSnowball = (ball, isLight) => {
      const { x, y, r } = ball;
      ctx.save();
      const grad = ctx.createRadialGradient(
        x - r * 0.28,
        y - r * 0.28,
        Math.max(0.8, r * 0.1),
        x,
        y,
        r
      );
      // Clean matte-snow finish like Anthropic's Claude Code snowball
      grad.addColorStop(0, '#f8f9fa');
      grad.addColorStop(0.72, '#e9edf2');
      grad.addColorStop(1, isLight ? '#cfd7e3' : '#d8dee6');

      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.strokeStyle = isLight ? 'rgba(130, 148, 175, 0.45)' : 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.restore();
    };

    const drawFrame = (dt = 0) => {
      ctx.clearRect(0, 0, width, height);
      const isLight = themeRef.current === 'light';

      // 1. Update & draw tiny crisp snow crystals (no blurry glow)
      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i];
        if (dt > 0) {
          f.phase += f.swaySpeed * dt;
          f.y += f.vy * dt;
          f.x += (f.vx + Math.sin(f.phase) * f.swayAmp) * dt;

          const snowY = height - getSnowHeightAt(f.x);
          if (f.y >= snowY) {
            depositSnowAt(f.x, f.r * 0.42);
            flakes[i] = createFlake(width, height, false);
          } else if (f.y > height + 6) {
            flakes[i] = createFlake(width, height, false);
          } else if (f.x < -8) {
            f.x = width + 4;
          } else if (f.x > width + 8) {
            f.x = -4;
          }
        }

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        if (isLight) {
          ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.92, f.opacity + 0.16)})`;
        } else {
          ctx.fillStyle = `rgba(244, 246, 249, ${f.opacity})`;
        }
        ctx.fill();
      }

      if (dt > 0) {
        relaxSnowCols();

        // Gently settle snowballs onto the snow contour
        for (let i = 0; i < settledBalls.length; i += 1) {
          const b = settledBalls[i];
          b.vy += 0.28 * dt;
          b.x += b.vx * dt;
          b.y += b.vy * dt;
          b.vx *= Math.pow(0.92, dt);

          if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * 0.35; }
          if (b.x > width - b.r) { b.x = width - b.r; b.vx = -Math.abs(b.vx) * 0.35; }

          const floorY = height - getSnowHeightAt(b.x) * 0.7 - b.r * 0.78;
          if (b.y >= floorY) {
            b.y = floorY;
            if (Math.abs(b.vy) > 1.2) {
              b.vy = -b.vy * 0.22;
            } else {
              b.vy = 0;
              b.vx *= 0.80;
            }
          }
        }
      }

      // 2. Draw crisp, low-profile matte snow drift along the bottom (Anthropic style)
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, height);
      ctx.lineTo(0, height - snowCols[0]);
      for (let i = 1; i < snowCols.length; i += 1) {
        const prevX = (i - 1) * COL_STEP;
        const prevY = height - snowCols[i - 1];
        const curX = i * COL_STEP;
        const curY = height - snowCols[i];
        const midX = (prevX + curX) * 0.5;
        const midY = (prevY + curY) * 0.5;
        ctx.quadraticCurveTo(prevX, prevY, midX, midY);
      }
      ctx.lineTo(width, height - snowCols[snowCols.length - 1]);
      ctx.lineTo(width, height);
      ctx.closePath();

      const bankGrad = ctx.createLinearGradient(0, height - MAX_SNOW_HEIGHT, 0, height);
      bankGrad.addColorStop(0, isLight ? '#ffffff' : '#eef1f5');
      bankGrad.addColorStop(1, isLight ? '#e8eef6' : '#dfe4ec');
      ctx.fillStyle = bankGrad;
      ctx.fill();

      ctx.strokeStyle = isLight ? 'rgba(148, 168, 198, 0.45)' : 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();

      // 3. Draw settled snowballs + active rolled snowball
      for (let i = 0; i < settledBalls.length; i += 1) {
        drawSnowball(settledBalls[i], isLight);
      }
      if (activeBall) {
        drawSnowball(activeBall, isLight);
      }
    };

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', onMouseUp);
    window.addEventListener('dblclick', onDoubleClick);

    let lastTs = performance.now();
    const tick = (now) => {
      const dt = Math.min(2.5, Math.max(0.25, (now - lastTs) / 16.67));
      lastTs = now;
      drawFrame(motionRef.current ? dt : 0);
      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', onMouseUp);
      window.removeEventListener('dblclick', onDoubleClick);
      if (animId) cancelAnimationFrame(animId);
    };
  }, [snowEnabled]);

  if (!snowEnabled) return null;

  return (
    <div className="snow-overlay no-print" aria-hidden="true">
      <canvas ref={canvasRef} className="snow-canvas" />
    </div>
  );
}
