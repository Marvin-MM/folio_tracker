// iOS selects a launch image by screen dimensions in CSS pixels, DPR and
// orientation. The landscape raster has the opposite pixel dimensions.
const screens = [
  [375, 667, 2], [375, 812, 3], [414, 736, 3], [414, 896, 2], [414, 896, 3],
  [390, 844, 3], [393, 852, 3], [402, 874, 3], [420, 912, 3],
  [428, 926, 3], [430, 932, 3], [440, 956, 3],
  [768, 1024, 2], [744, 1133, 2], [810, 1080, 2], [820, 1180, 2],
  [834, 1112, 2], [834, 1194, 2], [834, 1210, 2], [1024, 1366, 2], [1032, 1376, 2],
] as const;

export const iosStartupImages = screens.flatMap(([width, height, dpr]) =>
  (["portrait", "landscape"] as const).flatMap(orientation =>
    (["light", "dark"] as const).map(theme => {
      const [w, h] = orientation === "portrait" ? [width, height] : [height, width];
      return {
        url: `/splash/splash-${theme}-${w * dpr}x${h * dpr}.png`,
        media: `(device-width: ${width}px) and (device-height: ${height}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: ${orientation}) and (prefers-color-scheme: ${theme})`,
      };
    })
  )
);
