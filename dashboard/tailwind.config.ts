import type { Config } from 'tailwindcss'

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        surface: '#0A0F14',
        panel: '#0F1620',
        'panel-2': '#131C28',
        edge: '#1F2A38',
        grid: '#15202E',
        ink: '#E6EDF3',
        'ink-2': '#B7C3D0',
        muted: '#6B7B8C',
        dim: '#3D4A5A',
        app: '#5BE5C9',
        wired: '#38B2AC',
        compressed: '#C9A14A',
        swap: '#FF5C5C',
        ceiling: '#4A5568',
      },
      fontFamily: {
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        sans: ['Manrope', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      letterSpacing: {
        widest2: '0.3em',
      },
    },
  },
  plugins: [],
} satisfies Config
