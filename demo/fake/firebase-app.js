// デモ版用：Firebase の代わり（本番には一切接続しません）
export function initializeApp(config, name) {
  return { name: name || "[DEFAULT]", options: {} };
}
