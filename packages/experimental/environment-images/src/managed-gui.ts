/** Release pins for the offline Orsus GUI with the /opt/orsus helper and desktop browsers. */
export const managedGui = {
  catalogRef: 'orsus/env-gui@sha256:403146e8e67f02f15bbba4af80d436a75f2d2aa73c699c2a780ec749e392e3bc',
  previousRefs: [
    'orsus/env-gui@sha256:1b8133ca947b3bb43ac9522f3c69a12b0d5384179dbe42037978c656e7802870',
    'orsus/env-gui@sha256:b25e48bbcda46dc8efb789a5619fa14cf59f08c5a0e20d009f4f46ea01b10385',
  ],
  platform: 'linux/arm64',
  ref: 'orsus/env-gui@sha256:41ec96080cca488bab49706c1e7da65214f9481b30efa55f1d892f935c53e81a',
  platformRef: 'orsus/env-gui@sha256:6e2dacf8e1cb399e7706fe0f540062387a4d74cb9f96f379dedd787630de6027',
} as const
