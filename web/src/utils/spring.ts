// 基于 Apple WWDC Fluid Interfaces 的二阶弹簧物理模型，使用设计师友好的 damping (阻尼比) 与 response (响应周期秒数) 参数化。
// 任何时刻更新 target 均从当前实时 value 与 velocity 无缝衔接，支持中途随时打断与反向手势。
export interface SpringValue {
  value: number;
  target: number;
  velocity: number;
}

export interface SpringConfig {
  damping: number;  // 1.0 = 临界阻尼零回弹；~0.82 = 带手势动量时的轻盈微弹
  response: number; // 响应时间尺度（秒），默认 0.34s
}

export const DEFAULT_SPRING: SpringConfig = {
  damping: 1.0,
  response: 0.34,
};

export const MOMENTUM_SPRING: SpringConfig = {
  damping: 0.84,
  response: 0.36,
};

const EPSILON_POS = 0.0005;
const EPSILON_VEL = 0.005;

// stepSpring 使用半隐式欧拉 + 子步细分推进单维弹簧状态，返回该维度是否仍在运动中
export function stepSpring(s: SpringValue, dtSec: number, cfg: SpringConfig = DEFAULT_SPRING): boolean {
  const clampedDt = Math.min(dtSec, 0.064);
  const subSteps = clampedDt > 0.018 ? 3 : 2;
  const h = clampedDt / subSteps;

  const omega = (2 * Math.PI) / Math.max(0.05, cfg.response);
  const stiffness = omega * omega;
  const dampingCoeff = 2 * cfg.damping * omega;

  for (let i = 0; i < subSteps; i++) {
    const displacement = s.value - s.target;
    const accel = -stiffness * displacement - dampingCoeff * s.velocity;
    s.velocity += accel * h;
    s.value += s.velocity * h;
  }

  if (Math.abs(s.value - s.target) < EPSILON_POS && Math.abs(s.velocity) < EPSILON_VEL) {
    s.value = s.target;
    s.velocity = 0;
    return false;
  }
  return true;
}

// Apple 原版手势释放动量落点预测公式：将松手瞬间的指尖速度投射为自然滑行终点
export function projectMomentum(initialVelocityPxPerSec: number, decelerationRate = 0.994): number {
  return ((initialVelocityPxPerSec / 1000) * decelerationRate) / (1 - decelerationRate);
}

// Apple 边界橡皮筋渐进阻力公式：越界越远跟随幅度越小，避免生硬死停
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  if (dimension <= 0 || overshoot === 0) return 0;
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}
