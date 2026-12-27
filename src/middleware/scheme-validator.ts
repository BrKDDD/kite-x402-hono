import type { Context, Next } from "hono";
export interface RoutePaymentPolicy {
  acceptedSchemes: string[];
  minAmountUsd: number;
  facilitatorRequired?: boolean;
}
export interface VerifiedPaymentMetadata {
  scheme: string;
  amountUsd: number;
  facilitatorVerified: boolean;
}
/** Place after verification; metadata must come from trusted server code. */
export const createSchemeValidator = (
  policy: RoutePaymentPolicy,
  resolve?: (
    c: Context,
  ) =>
    | VerifiedPaymentMetadata
    | undefined
    | Promise<VerifiedPaymentMetadata | undefined>,
) => {
  // 校验将实际安装的同一份策略，避免配置 getter 在检查后替换准入条件。
  const acceptedSchemes = [...policy.acceptedSchemes];
  if (!acceptedSchemes.length) throw new Error("Invalid payment policy");
  const minAmountUsd = policy.minAmountUsd;
  if (!Number.isFinite(minAmountUsd) || minAmountUsd < 0)
    throw new Error("Invalid payment policy");
  const facilitatorRequired = policy.facilitatorRequired;
  return async (c: Context, next: Next) => {
    const payment = await resolve?.(c);
    let admitted = false;
    // 方案不匹配时仍不读取金额；可信 resolver 的元数据不等于链上结算证明。
    if (payment && acceptedSchemes.includes(payment.scheme)) {
      const amountUsd = payment.amountUsd;
      admitted =
        Number.isFinite(amountUsd) &&
        amountUsd >= minAmountUsd &&
        (!facilitatorRequired || payment.facilitatorVerified === true);
    }
    if (!admitted) {
      return c.json({ error: "payment_policy_not_satisfied" }, 402, {
        "cache-control": "no-store",
      });
    }
    await next();
  };
};
