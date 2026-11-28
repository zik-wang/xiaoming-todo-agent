export const importActions = ["确认加入清单", "取消这次导入"];
export const conflictActions = ["保留原安排", "两件都保留", "新事项推后30分钟"];
export function reviewKind(text: string) {
  if (!/\n〔安排草稿:[A-Za-z0-9_-]+〕$/u.test(text)) return;
  if (text.startsWith("附件待办草稿")) return "import";
  if (text.startsWith("时间冲突")) return "conflict";
}
export const reviewText = (text: string) =>
  reviewKind(text) ? text.slice(0, text.lastIndexOf("\n〔安排草稿:")) : text;
