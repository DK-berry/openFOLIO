import "./runtime";
import { InvalidInput } from "../http";
export function control() {
  const call = globalThis.openfolio?.native;
  if (!call) throw new InvalidInput("仅桌面会话可用", undefined, 403);
  return call;
}
type DesktopLock = { owner?: string };
const app = globalThis as typeof globalThis & { desktopLock?: DesktopLock };
export const lock = (app.desktopLock ??= {});
export function acquire(owner: string) {
  if (lock.owner) throw new InvalidInput("请等待当前桌面操作完成", undefined, 409);
  lock.owner = owner;
  return () => {
    if (lock.owner === owner) delete lock.owner;
  };
}
