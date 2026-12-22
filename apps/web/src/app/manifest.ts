import type { MetadataRoute } from 'next';

/** Lets the site be added to a phone's home screen and open without browser chrome. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'One Fifteen',
    short_name: 'One Fifteen',
    description: 'Beat Saber tournaments: live map pools, pick and ban, lineups and player stats.',
    start_url: '/',
    display: 'standalone',
    background_color: '#161616',
    theme_color: '#161616',
    icons: [
      { src: '/logo-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/logo-1024.png', sizes: '1024x1024', type: 'image/png' },
    ],
  };
}
