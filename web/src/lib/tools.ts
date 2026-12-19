/* 显示用的小工具 */

export const fmtMs = (ms?: number) => (ms == null ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
export const num = (n: number) => n.toLocaleString();
