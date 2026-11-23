// Register the bundled face using the family declared in the design tokens.
// Font loading never blocks the application or requires a third-party service.
export function loadFonts() {
  if (!('FontFace' in window) || !document.fonts) return;
  const family = getComputedStyle(document.documentElement)
    .getPropertyValue('--font-name')
    .trim();
  if (!family) return;
  const face = new FontFace(family, 'url("/fonts/manrope-variable.ttf")', {
    weight: '200 800',
    display: 'swap',
  });
  document.fonts.add(face);
  void face.load().catch(() => {
    // The token's local fallback remains readable if the asset cannot load.
  });
}
