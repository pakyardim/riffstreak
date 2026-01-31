import sharedConfig from '../../libs/ui-shared/tailwind.config.js';

/** @type {import('tailwindcss').Config} */
export default {
  ...sharedConfig,
  content: ['./src/**/*.{js,jsx,ts,tsx}', '../../libs/ui-shared/src/**/*.{js,jsx,ts,tsx}'],
};
