/**
 * Pinned downloads of the official Colab connection: the `uv` release archives and the hash-pinned Python packages of
 * `google-colab-cli` 0.8.1. Regenerate the packages with `uv pip compile --universal --generate-hashes
 * --python-version 3.12 --only-binary :all:` and keep the hashes of the wheels of the six supported platforms.
 * Intel Macs take `cryptography` 48.0.1, the last release with a wheel for them.
 * @module @moonweaveai/orsus-experimental-integration-apps/colab-pins
 */

/** `uv` release that installs the tool. */
export const UV_VERSION = '0.14.0'

/** One `uv` release archive. */
export interface UvAsset {
  readonly file: string
  readonly sha256: string
  /** Path of the program inside the unpacked archive. */
  readonly binary: string
}

/** Official `uv` archives by `<platform>-<arch>`, with the SHA-256 GitHub publishes for each. */
export const UV_ASSETS: Readonly<Record<string, UvAsset>> = {
  'darwin-arm64': {
    file: 'uv-aarch64-apple-darwin.tar.gz',
    sha256: '9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1',
    binary: 'uv-aarch64-apple-darwin/uv',
  },
  'darwin-x64': {
    file: 'uv-x86_64-apple-darwin.tar.gz',
    sha256: '07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45',
    binary: 'uv-x86_64-apple-darwin/uv',
  },
  'win32-x64': {
    file: 'uv-x86_64-pc-windows-msvc.zip',
    sha256: '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f',
    binary: 'uv.exe',
  },
  'win32-arm64': {
    file: 'uv-aarch64-pc-windows-msvc.zip',
    sha256: '8499027486706f43a068b484e8ff22cc2eafe84d9207da46de848832544ff404',
    binary: 'uv.exe',
  },
  'linux-x64': {
    file: 'uv-x86_64-unknown-linux-musl.tar.gz',
    sha256: 'faea6f7a44be208b108a0356a889cad02491e558920276c8622cf8c9d2caca08',
    binary: 'uv-x86_64-unknown-linux-musl/uv',
  },
  'linux-arm64': {
    file: 'uv-aarch64-unknown-linux-musl.tar.gz',
    sha256: 'b2e6fd5c9810c7a510850c23d53b673c46c38cbdf88c20c20a4e2f2fcc6c699c',
    binary: 'uv-aarch64-unknown-linux-musl/uv',
  },
}

/** Requirements installed with `--require-hashes` into the tool's own environment. */
export const COLAB_REQUIREMENTS = `annotated-doc==0.0.7 --hash=sha256:6bc31bbbec6dfaaedc1676dbc11dbda96fe22a2b5c400e9ebad113fec44a9dc6
annotated-types==0.9.0 --hash=sha256:aaec44242fa1ca64010f6ee8b9f5c19108ad9d0ffed1bdf51a6676c639261ed0
asttokens==3.0.2 --hash=sha256:9da13157f5b28becde0bd374fc677dcd3c290614264eff096f167c469cd9f933
attrs==26.1.0 --hash=sha256:c647aa4a12dfbad9333ca4e71fe62ddc36f4e63b2d260a37a8b83d2f043ac309
certifi==2026.11.20 --hash=sha256:7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f
cffi==2.1.1 ; implementation_name == 'pypy' or platform_python_implementation != 'PyPy' --hash=sha256:208f941bb9d18e768138677f0a6d2ce01f590df56043dda1df1535ac57c88517 --hash=sha256:210019b6c7cf07f081b4c54635c8cf744377001350e29cc0f81c4377b4797735 --hash=sha256:68e62fe11f30d5ca8289242866f0a5291402d8529ca2178ab8afc5c9694ae890 --hash=sha256:7bde5e4cc5c10140859842b9d383af292b22639a4dffb725314baf45968cef80 --hash=sha256:c1453022f490d2459a11819d83ad1d586e9ff65a12ac3e705ffebd46d3685dcf --hash=sha256:c8c69575568085ba0b1b10c0249d779a214aea6f6522e949a0fc9fb0fcb449d0 --hash=sha256:f53e442b08449d42821fa4a4fba000095af9f62742a500f978a9f557ec44339a --hash=sha256:f81b3b8f3d4e343550fa4baa0e479bba9f2d29ce9c2e9b51d1ce1718d7442fcf
charset-normalizer==3.5.3 --hash=sha256:1b2704f4651539eab50ba104a975b96c3cd5246011aa0755d2dd71ac12546644 --hash=sha256:26c6ad87bb79628954b52f8f7b9e18ab5cd9667546712ded9689fb7677e630d6 --hash=sha256:366f5efe95a6149ecbcebf779c2594a6a4ff6fc116402826c72ed0eccd6aabe9 --hash=sha256:3e8da696ef1935a019c10ec16555a062183ddf6d5901e296edeca4b2a8f84e1d --hash=sha256:40b2ba91f0851aa864994b3c7022e4d96d09026717e6a72e44410d6fb3a74a13 --hash=sha256:70f65dd0c2ed79ea2d9776096e9c7d25e398c2c03eb31877753598d201d91784 --hash=sha256:84356c7b7ddf090e3e4692cb99fc820e6189b5f6662ca7e8589f41095cc8efca --hash=sha256:87f7d6c595465a25d33fa3d5215a571a98c4cad00ead3ad18ebfb62adb3d3e6e --hash=sha256:92bf85ecec3ad6374ae50d870bd1deb34de12bc1158b5fd09036d4c435c6f58c --hash=sha256:948fb3649416a70bcdbb267d79c7048e8aa16e989ab9da09f416e67cdd3d6b8c --hash=sha256:96e268b0cbda016ac519513294fcd17032264085b600abaac58b93049477e132 --hash=sha256:a5a7e0326566759f9a7bc44f4b9a179cc40a297e09e759b0bc7c848c06347527 --hash=sha256:d4e7ecaa25f0dae672ac783c2e5aa9054a62e011749d64ff47b887af360a3e82 --hash=sha256:e4f85c34f9be32ec5568a0668fb8bc029d3e729285fb8fccc38695e185379a9b --hash=sha256:e5e4785d8a0adeadfbdf75f4efc357911842674651cbafd7e97f69b11ec3cbc6
click==8.5.1 --hash=sha256:8bb5376d2006950386f8c6427613334a2acadc5f559cb80e638d00b4df957e37
colorama==0.4.6 ; sys_platform == 'win32' --hash=sha256:4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6
cryptography==48.0.1 ; platform_machine == 'x86_64' and sys_platform == 'darwin' --hash=sha256:0ee6ea481db1ab889cba043ec1eda17bb9c1ea79db6722f779c3667f9f70322f --hash=sha256:2c37f2461406063b417837f5f3daab668652acd82423efcd7f0a9f04be972de1 --hash=sha256:32143b24adb918f078134e1e230f1eb8cc04886b92c28b5f0041aaf3e5699225 --hash=sha256:3752f2dbc8f07a30aad2932c986cea495b03bb554887828225da104f732852b6 --hash=sha256:39489bfca54c7a1f6b297efcd8bc608ab92d16c4ca631b0cad4da46724588b24 --hash=sha256:3e4a1a3232eef2e6c732827d5722db29a0cc8b27af2a4d865b094cf954be9ca1 --hash=sha256:48fe40804d4caa2288f24e70ca8c64c42dd826da0ad7e4f1b41b2128d679e6c8 --hash=sha256:4ab0a343c807bbcd90c971cd1ecf072937cd01847a9e002bef88fb47ac6be577 --hash=sha256:4fdc69f8e4316bcf0c8c8ec1f26f285d12e8142d88d96c876a59a03be3f6ae67 --hash=sha256:66fd0771e7b9c6dcd44cf1120690d2338d16d72795cf40cae2786a39eba65429 --hash=sha256:86be3b1b0b6bf09482fb50a979c508d2950ed95f5621ec77f4e385962006b83a --hash=sha256:86fe77abb1bd87afb251d4d02ada7ecf53a32cee9b67d976abb2e45a13297475 --hash=sha256:88c852a0ae366e262e5a1744b685e6a433dc8788dd2a277e418bf4904203609d --hash=sha256:9a49ca6c81417f6a5edb50375a60cccdd70fa0a91a5211829dbea74eba94d2ac --hash=sha256:9bd3f92d76217892b15df84ca256c2c113d386fdda7a7d8691aeeced976507c6 --hash=sha256:b74ca3b8e5ecdd833bf6a002ca41b4793bb27fb8f1c06ffaf2643c9e9140e31b --hash=sha256:eb86ce1af36fe65041b6db9a8bb064ee621a7e5fded0f80d475ec243477cd242 --hash=sha256:f0d27a5696721ef7a672b8c810f6aded391058e0b9486e63e6d93baf765da691 --hash=sha256:f2ceef93cb096aa3c4cc4b5c94ca6131f9196d28c64d6111533402a9b2054d41 --hash=sha256:fe0180af5bf9236518a087e35bf2d9a347d5f5f51e63c579d683ddff424e3d46
cryptography==51.0.1 ; platform_machine != 'x86_64' or sys_platform != 'darwin' --hash=sha256:0555f595f0c11827b2560d7f426cb8e7f149647fea4c51c459145864aca46d4c --hash=sha256:17805e0fa1d90997b0841d4091e7f96b333af9ad5807f6dfee3ea2e630f5ed54 --hash=sha256:1910e35b139d9521455c7883e17b07d11a47ecbf45c75abf31324e27b0987eae --hash=sha256:2dee44de9454b6530a36f2eb8cc4945c4240b9c5684f6196b19500c5ab647fff --hash=sha256:4378e87a8501905bbc787de83e54bc6e443e414733a761d121f565d6627d75ac --hash=sha256:4cff43c6fde29acf0466adca952a9be5832e08fc4486d2e2bc500578b15c4854 --hash=sha256:4f5bfcf5736c4ab02a0fe25ae0fd1f9fc4153632e52bbe4a6f61a2cdd89d8ebe --hash=sha256:51cc4746ce08b4c6eb6d923e2951e020f4caf4f42a9859a9e24a6fa9ca448536 --hash=sha256:5aab91224c3816f77309554a2ffa0d00df12c335fee028e17d448678a2bd71c3 --hash=sha256:6fe917cfba469a4a74cb2fd809d8ea31948f6435c3ce188cec79442667ab3490 --hash=sha256:a9ce87e3b7c2c61e1372b350b2456e8944704f816fb1d9c16e884e783bf013e3 --hash=sha256:ac0637b46738379d47752aba8beeb081fb5872e185616037a9879d5c3bf9d1cd --hash=sha256:aed7bd2c5880af4e8dca50e56433c2f796a024fd6320f6eec904e228fccecae9 --hash=sha256:b5490f60ed5d4f30ac82248c09ed32fbf9c6db71d1bf71037063e4bbd7fce94f --hash=sha256:bd30acaa76c9f3a0037cb2a9250558bf207b98b9fc97dc1322654986f8a789c2 --hash=sha256:cd58d026106a02004e3ddb0e4c117ae6dcd84efb2db406d5732e6410580d5dc9 --hash=sha256:da039a0be9bf0d9f45d9993dc73335791f254049fb0acedf83b8af86d6dd99d4 --hash=sha256:e144bf3a24ddf7aeec2310e9ffb56d55fc690e8a2e6f6c1b4bb6a565acc152ce --hash=sha256:ea75cbfc150a4341ba46e24242031aba4600321941a17b356ee740d9078e1f67 --hash=sha256:ebbced27e4707c8871ba65533b3375a2686592f14a5e928d8006ecce8d548c95 --hash=sha256:f2fba05f966c2b3e7f04b7978ffaf79c6c857d1535b8345968bd81958ff3f89b
executing==2.3.0 --hash=sha256:736e859c9f8701f11fcf516856f26f562e04776387824b43a35a1dfe21c84122
fastjsonschema==2.22.3 --hash=sha256:f670b443830b75aca3f00b75949efa20f4b2a80302ec7a21505c28dd54cffd43
filelock==4.7.0 --hash=sha256:4683ff145006a0a568ae9ebcacedab5b7c36974ff1852beb8d24eb543b68769b
google-auth==2.63.7 --hash=sha256:f16b9bebc3ce358cbc1196d2ce052c8aad0742a0ab869ec07f85de586abb6058
google-auth-oauthlib==1.6.0 --hash=sha256:e7057df843732e031bbe0f3666172166b4080bccf05df1f6d84bc9993aea6c9b
google-colab-cli==0.8.1 --hash=sha256:ea7cb8a6a2ec33ac02394dc7be8acd11ca1f31444e1fa529813e8298a1d0b29e
html2text==2025.4.15 --hash=sha256:00569167ffdab3d7767a4cdf589b7f57e777a5ed28d12907d8c58769ec734acc
idna==3.22 --hash=sha256:31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4
ipython==9.19.1 --hash=sha256:06158707d8bb83f0bb0f03cc358de185dcf2fe99187bbce03e9971c22616a7c5
ipython-pygments-lexers==1.2.0 --hash=sha256:6e3bff09c54a4f39050fcf99b4da5e07442831ba14cd1d1537728adf5222ad1f
jaraco-classes==3.4.0 --hash=sha256:f662826b6bed8cace05e7ff873ce0f9283b5c924470fe664fff1c2f00f581790
jaraco-context==6.1.2 --hash=sha256:bf8150b79a2d5d91ae48629d8b427a8f7ba0e1097dd6202a9059f29a36379535
jaraco-functools==4.6.0 --hash=sha256:99e3dc0060c5cbe8fcd1cdb36258e2a65ca40f1566b2033b12abb1bb44dd3c30
jedi==0.20.2 --hash=sha256:cd9f187fc3e25f7ebe0f512b436369db1f9d8b7c242a0b23159a7c0fd012fb1b
jeepney==0.9.0 ; sys_platform == 'linux' --hash=sha256:97e5714520c16fc0a45695e5365a2e11b81ea79bba796e26f9f1d178cb182683
jsonschema==4.26.0 --hash=sha256:d489f15263b8d200f8387e64b4c3a75f06629559fb73deb8fdfb525f2dab50ce
jsonschema-specifications==2025.9.1 --hash=sha256:98802fee3a11ee76ecaca44429fda8a41bff98b00a0f2838151b113f210cc6fe
jupyter-client==8.10.0 --hash=sha256:5f73f24f22fa25192cfff6b23c051932a2473a797b05734aff495b392103e14e
jupyter-core==5.9.1 --hash=sha256:ebf87fdc6073d142e114c72c9e29a9d7ca03fad818c5d300ce2adc1fb0743407
jupyter-kernel-client==0.9.0 --hash=sha256:77acb8f2f738d97625d6bd01ee8cf21c4d59790b7ba464108712db3870416f20
jupyter-mimetypes==0.3.0 --hash=sha256:2a5be46530a646c3a1be789a20fcfff1e72c632c1b1ca5d36a64f0435d9d2af1
keyring==25.7.0 --hash=sha256:be4a0b195f149690c166e850609a477c532ddbfbaed96a404d4e43f8d5e2689f
keyrings-alt==5.0.2 --hash=sha256:6be74693192f3f37bbb752bfac9b86e6177076b17d2ac12a390f1d6abff8ac7c
markdown-it-py==4.4.0 --hash=sha256:54aabf22be5c222fb6267aa11bed4c616658c7cee1ba0dc9bd87a1e3258395ad
matplotlib-inline==0.2.2 --hash=sha256:3c821cf1c209f59fb2d2d64abbf5b23b67bcb2210d663f9918dd851c6da1fcf6
mdurl==0.1.2 --hash=sha256:84008a41e51615a49fc9966191ff91509e3c40b939176e643fd50a5c2196b8f8
more-itertools==11.2.1 --hash=sha256:35a7377edd1dd6608dcb2cdf534ded55ea32d49448875ad042cd3f879fb1ded0
nbformat==5.11.1 --hash=sha256:cc6698fa75f4fab8755ead786317815f13a6fee3b53311c0abb1a8b51d52f7ec
oauthlib==4.0.1 --hash=sha256:498a298876e996301950a5b053d12c31628bb7b895db03666430c69ce182eb61
packaging==26.4 --hash=sha256:81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2
parso==0.8.8 --hash=sha256:240c5454e1bd2bcde472260640c1bd2ca64ca208f9e774296275fe9ee231b98c
pexpect==4.9.0 ; sys_platform != 'emscripten' and sys_platform != 'win32' --hash=sha256:7236d1e080e4936be2dc3e326cec0af72acf9212a7e1d060210e70a47e253523
platformdirs==4.16.0 --hash=sha256:b1e850499b77dd0c1d949a34c72f54efa964c59e66eb94bcc9ea05ceeb33dc18
prompt-toolkit==3.0.53 --hash=sha256:01c0891d7f9237d5e339f7d3e42cdae80b7534abb1c7c0e3352efba6231492f2
psutil==7.2.2 ; sys_platform != 'android' and sys_platform != 'cygwin' and sys_platform != 'emscripten' --hash=sha256:076a2d2f923fd4821644f5ba89f059523da90dc9014e85f8e45a5774ca5bc6f9 --hash=sha256:1a7b04c10f32cc88ab39cbf606e117fd74721c831c98a27dc04578deb0c16979 --hash=sha256:8c233660f575a5a89e6d4cb65d9f938126312bca76d8fe087b947b3a1aaac9ee --hash=sha256:b0726cecd84f9474419d67252add4ac0cd9811b04d61123054b9fb6f57df6e9e --hash=sha256:b58fabe35e80b264a4e3bb23e6b96f9e45a3df7fb7eed419ac0e5947c61e47cc --hash=sha256:eb7e81434c8d223ec4a219b5fc1c47d0417b12be7ea866e24fb5ad6e84b3d988 --hash=sha256:ed0cace939114f62738d808fdcecd4c869222507e266e574799e9c0faa17d486 --hash=sha256:fd04ef36b4a6d599bbdb225dd1d3f51e00105f6d48a28f006da7f9822f2606d8
ptyprocess==0.7.0 ; sys_platform != 'emscripten' and sys_platform != 'win32' --hash=sha256:4b41f3967fce3af57cc7e94b888626c18bf37a083e3651ca8feeb66d492fef35
pure-eval==0.2.4 --hash=sha256:96cae060a313cfaad51bb761278bfb0e62dc0248d9315a81173752dc546cd37a
pyasn1==0.6.5 --hash=sha256:4017b0fce125096b8573b39c989fdb1a4b19cf761e683398184550fea0e66587
pyasn1-modules==0.4.2 --hash=sha256:29253a9207ce32b64c3ac6600edc75368f98473906e8fd1043bd6b5b1de2c14a
pycparser==3.12 ; implementation_name == 'pypy' or (implementation_name != 'PyPy' and implementation_name != 'pypy' and platform_python_implementation != 'PyPy') --hash=sha256:a076f3f489b39b43ed13563a1dafe42447445bec2e294154ec5c57fcdda4c85e
pydantic==2.14.4 --hash=sha256:653a2ad9f6d8858529c77c72717d0ea991d6c6837fe683246b2f4b2bbfc3fadc
pydantic-core==2.50.5 --hash=sha256:07a62d44515d674d750cfd86b7ce1dd93111be870f378d7c27b37aeb78d0cb4a --hash=sha256:24d23de96195ff9637e5940a7fbde3bea6a355b26fb5f491737dd803aa5d5a93 --hash=sha256:2d785ae9ff0ac485567f27f4fc53712268916e04be4a590160e5bf55b096225a --hash=sha256:3cf575867ecaf89aca440e5a4253d2facf1ca37bab30a4e8c205ec611228126a --hash=sha256:470bbc2495367f60d3ca849a8039e4c164701d10637e7743f4427d92651bdb6d --hash=sha256:a9bcf23628860d5a90cacdc188ee3b7d0547a38eb985214f03e7002a6ca0e558 --hash=sha256:b66f2434c895652ac21c030d5a3a92c7811f0f9b98af41bf35be899c2d34aa4c --hash=sha256:baa107902f8e38011a5f79836d905eb6bfaac1d4b0bd09fc86509b711d0b09c8
pygments==2.21.1 --hash=sha256:25abec17e464ad42ce80606a0f2f9d9097c59868e168ec41f28620c1d74f15e6
pysocks==1.7.1 --hash=sha256:2725bd0a9925919b9b51739eea5f9e2bae91e83288108a9ad338b2e3a4435ee5
python-dateutil==4.0.0 --hash=sha256:a5e246f79eb80475e691bf93862cead98decd8a498cf53ba0516fcdc0f50dc1c
pywin32-ctypes==0.2.3 ; sys_platform == 'win32' --hash=sha256:8a1513379d709975552d202d942d9837758905c8d01eb82b8bcc30918929e7b8
pyzmq==27.3.0 --hash=sha256:15155fd8f308d3bd47f67a8f6cc809f9db90abbf63c514c384a17622e2cf080f --hash=sha256:2187a5ca80691a5edb30690f02d9fb714e2c32d3dfdeb652e159ff5da2dd4283 --hash=sha256:220095b4c11b0542ae5c0d67411331d3819753ee9ec0468e63a4ca6fd4ccf50f --hash=sha256:3ea8e8fa5c097e68fef91d70b150fda96f307758103868018fc4deeb9c214122 --hash=sha256:858fe25231e0fd8612da142efde019faa5ef63fa150a821a27870e791b38c798 --hash=sha256:ad8b828407caee77ff3ab0bdb2984ee8d48922328b226e8fda7c84a71a55dbb4 --hash=sha256:d317685b83663fbd03ca8b5c34add7463e9bed094e3e1a69d2a895130b64ffaf
referencing==0.37.0 --hash=sha256:381329a9f99628c9069361716891d34ad94af76e461dcb0335825aecc7692231
requests==2.34.2 --hash=sha256:2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0
requests-oauthlib==2.0.0 --hash=sha256:7dd8a5c40426b779b0868c404bdef9768deccf22749cde15852df527e6269b36
rich==15.0.0 --hash=sha256:33bd4ef74232fb73fe9279a257718407f169c09b78a87ad3d296f548e27de0bb
rpds-py==2026.12.2 --hash=sha256:108ed56193ac9132daa3cc705ab08359f401c3925426ca6c5e1ff71cb1a608b9 --hash=sha256:1da02b44c0d416732e6175f664e7d3c05b73df1f1fdd1dd480e193caafd21f0f --hash=sha256:6dd2f03b32ceaa1845a67a3e86fb223d4a4b31477c47fd5685a24cb5426e23ce --hash=sha256:766949b55603920e450a9f38025af80cedd35d0af0237162067d929efa82aa9f --hash=sha256:8615a9994ed5b5f15d9be720a98e531c7716dbe535f87307b81138caaf616664 --hash=sha256:9a38ff1b4990b53b3ce0998a9e0bdd4e411b44549abf39a890c7020218b52999 --hash=sha256:ec4cec6f2b708358e6312308022fcd501cd65112ec06a7d561f8a954e9b8f6cf --hash=sha256:f3bb7eb44fcec13457fde9e215f7e7543cdc0f7ce6881aa4c78c3ca6b0088c31
secretstorage==3.5.0 ; sys_platform == 'linux' --hash=sha256:0ce65888c0725fcb2c5bc0fdb8e5438eece02c523557ea40ce0703c266248137
shellingham==1.5.4 --hash=sha256:7ecfff8f2fd72616f7481040475a65b2bf8af90a56c89140852d1120324e8686
stack-data==0.6.3 --hash=sha256:d5558e0c25a4cb0853cddad3d77da9891a08cb85dd9f9f91b9f8cd66e511e695
tornado==6.6.2 --hash=sha256:5fa3f777a5679422e6147a730cc6fec4eb08affc2683716e6e3a297e18b2c4eb --hash=sha256:98efc7b7a01a940e0089493212e22a8315baad89680956eb09a8c0017d1a4f13 --hash=sha256:a45c671e60d7332b5ee722f49b6ae30d343ffb371902b8b56f544676bf2fcaf5 --hash=sha256:bc14f0d5dbd6a9ff82227fd453030b88a9845c04e80374609d7a20f93e226519 --hash=sha256:be3d8ed2f637466a600f02f0028b81a8ce1311aee6857f7fc04877fe8b58629d --hash=sha256:c1df9d6fec69771228f74a597e1d06b54828f6270ab67226c3ccbd27b5d6b86f --hash=sha256:e8b69793d35ed2a4fae44062ef97a48639c48a58a73bc4d2e5f862ca74345a8f
traitlets==5.16.1 --hash=sha256:f775618166caa0396c8e337099240f2bd3e5e917d203b2e6fbe21a58d3cb1f6b
typer==0.30.2 --hash=sha256:9eea53e03882723811e797ce1de4b0696ae2a6bb01987de4f92c482eae3e1069
typing-extensions==4.16.0 --hash=sha256:481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8
typing-inspection==0.4.5 --hash=sha256:bc210535442b39e1bf2805e0c7a17dfd6a4ace760c84c7f7d16245d23a6b1c39
tzdata==2026.6 --hash=sha256:0a10eec6e13ef16b627fabed9a5f2ba61a62b1c67f327305f4e7e412a70b4aec
urllib3==2.8.1 --hash=sha256:12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435
wcwidth==0.9.6 --hash=sha256:282021de86c9a0df4e256368e23fb3051e125a796e3e1c23a127a0f7facfe08c --hash=sha256:588d1eca0332b5032ac36d659a429f6a0ed37e30a9160101d08352568d9f7349 --hash=sha256:651cfec43b0d5ac47a27df78223a669769339e50c2c65611c0372ead38d683d7 --hash=sha256:8250f11f3f4bf48fe4bacb076ebea90ccf68bd01e95fc93bf2899e28536f9d56 --hash=sha256:a1e564ff7fc57c735e8d798048c2be7ccad6f6e8caa5e2e44979ec56b98aa85c --hash=sha256:b5ed974aa361ba250d70d00aa03d6d5ba3badfb3c966c9243cc10c3ef7e0621d --hash=sha256:d71521ccee1bf117a6cc7d1fed8c8d926e908e5b8cda9bc6f84fef386be7233b --hash=sha256:e9dd836195f96d88671ca00e6ae1df2023c86017210bf6357daebd3ce7f2ebdc --hash=sha256:eab8b5b9a702918a4ecfc9461005020a6fc358df583c4be25fb198455624bd65
websocket-client==1.9.2 --hash=sha256:e1a673830a9c7bfa47b1cd3d5e4178f4c9651d80a4eab02c9c23a1c3ec6250ce
`
