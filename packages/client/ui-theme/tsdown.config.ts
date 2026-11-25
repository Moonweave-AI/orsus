import { clientBundle } from '../tsdown.client.ts'

export default clientBundle(
  import.meta.dirname,
  ['lib/types/index.js'],
  {
    lib: {
      copy: [{
        from: 'src/styles/{brand-font.css,montserrat-*.woff2,cantilune-display-*.woff2,inter-roman-*.woff2,Montserrat-OFL.txt,Inter-OFL.txt}',
        to: 'lib/styles',
      }],
    },
  },
)
