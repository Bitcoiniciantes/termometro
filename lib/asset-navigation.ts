/**
 * Navegação circular entre ativos (botões ‹/›).
 * Meio da lista anda ±1 com wrap-around; ativo fora da lista:
 * delta > 0 vai para o primeiro, delta < 0 para o último.
 */
export function neighboringAsset(
  assets: readonly string[],
  current: string,
  delta: number,
): string | null {
  if (!assets.length) return null;
  const currentIdx = assets.indexOf(current);
  if (currentIdx < 0) {
    if (delta > 0) return assets[0];
    if (delta < 0) return assets[assets.length - 1];
    return null;
  }
  if (delta === 0) return current;
  const nextIdx = (((currentIdx + delta) % assets.length) + assets.length) % assets.length;
  return assets[nextIdx];
}
