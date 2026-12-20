import { clientBundle } from '../tsdown.client.ts'

export default clientBundle(
  import.meta.dirname,
  ['lib/types/index.js'],
  {
    lib: {
      copy: [{
        from: 'src/styles/{brand-font.css,montserrat-*.woff2,orsus-display-*.woff2,inter-roman-*.woff2,jetbrains-mono-*.woff2,Montserrat-OFL.txt,Inter-OFL.txt,JetBrainsMono-OFL.txt}',
        to: 'lib/styles',
      }],
    },
  },
)
