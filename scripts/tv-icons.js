import { createRequire } from 'node:module';
// Bundle only the UI icons we use. The full Lucide UMD build targets newer browsers.
const icons = createRequire(import.meta.url)('lucide');
const names = [
  'TvMinimalPlay',
  'Clock3',
  'SlidersHorizontal',
  'ArrowDownWideNarrow',
  'FolderOpen',
  'LibraryBig',
  'Gauge',
  'ListVideo',
  'Check',
  'HardDrive',
  'House',
  'Settings',
  'LayoutGrid',
  'FolderClosed',
  'Play',
  'Pause',
  'LockKeyhole',
  'Hourglass',
  'ChevronRight',
  'ArrowLeft',
  'CircleCheck',
  'Film',
  'Star',
  'MonitorPlay',
  'Link2',
  'CircleAlert',
  'Clapperboard',
  'Ban',
  'WifiOff',
  'RefreshCw',
  'RotateCcw',
  'Sun',
  'MoonStar',
  'CloudSun',
  'CloudMoon',
  'Cloudy',
  'CloudFog',
  'CloudDrizzle',
  'CloudRain',
  'CloudSnow',
  'CloudLightning',
  'CloudOff',
  'Droplet',
  'Wind',
  'Sunrise',
  'Sunset',
  'MapPin',
  'ArrowUp',
  'ArrowDown',
];
export const tvIcons =
  'var tvIcons = ' +
  JSON.stringify(
    Object.fromEntries(
      names.map((name) => {
        const markup = icons[name]
          .map(
            ([tag, attrs]) =>
              '<' +
              tag +
              ' ' +
              Object.entries(attrs)
                .map(([k, v]) => k + '="' + v + '"')
                .join(' ') +
              '/>'
          )
          .join('');
        return [
          name,
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            markup +
            '</svg>',
        ];
      })
    )
  ) +
  ';';
