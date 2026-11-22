import type { SVGProps } from 'react';

const paths = {
  panel: 'M3 3h18v18H3z M9 3v18 M5 7h2 M5 11h2',
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  send: 'm22 2-7 20-4-9-9-4 20-7Z M22 2 11 13',
  history: 'M3 11a9 9 0 1 1 2.8 7 M3 4v7h7 M12 7v5l3 2',
  template:
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z M14 2v6h6 M8 12h8 M8 16h6',
  organization:
    'M3 21h18 M5 21V5l7-3 7 3v16 M9 7v2 M15 7v2 M9 12v2 M15 12v2 M10 21v-3h4v3',
  key: 'M15.5 2a6.5 6.5 0 0 0-6.1 8.7L2 18v4h4v-3h3v-3h2l2.3-2.4A6.5 6.5 0 1 0 15.5 2Z M16 6h.01',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
  check: 'm5 12 4 4L19 6',
  checkCircle: 'M22 11.1V12a10 10 0 1 1-5.9-9.1 M22 4 12 14l-3-3',
  alert: 'M12 8v5 M12 17h.01 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 6v6l4 2',
  activity: 'M2 12h4l3-9 6 18 3-9h4',
  refresh:
    'M20 7v5h-5 M4 17v-5h5 M6.1 5.5A8 8 0 0 1 20 12 M4 12a8 8 0 0 0 13.9 6.5',
  mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z m-2 2 10 7L22 6',
  arrow: 'M5 12h14 m-6-6 6 6-6 6',
  arrowUpRight: 'M7 17 17 7 M7 7h10v10',
  chevron: 'm9 5 7 7-7 7',
  plus: 'M12 5v14 M5 12h14',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  shield: 'm12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6l8-4Z m-4 10 3 3 5-5',
  copy: 'M9 9h12v12H9z M15 5V3H3v12h2',
  info: 'M12 11v6 M12 7h.01 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  lock: 'M5 10h14v12H5z M8 10V6a4 4 0 0 1 8 0v4',
  inbox: 'M4 3h16l3 12v6H1v-6L4 3Z M1 15h6l2 3h6l2-3h6',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
} as const;

export type IconName = keyof typeof paths;
export function Icon({
  name,
  size = 20,
  ...props
}: SVGProps<SVGSVGElement> & { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <path d={paths[name]} />
    </svg>
  );
}
