# Plus Jakarta Sans (static TTFs)

- Font: Plus Jakarta Sans 2.7.1, by Tokotype. License: SIL Open Font License 1.1 (`OFL.txt`).
- Source release: https://github.com/tokotype/PlusJakartaSans/releases/tag/2.7.1
- Archive: https://github.com/tokotype/PlusJakartaSans/releases/download/2.7.1/PlusJakartaSans-2.7.1.zip
  (SHA-256 `4bfc5cdf97d750423bb3d1d40ed8e529bc92288924d9c65e18ff486acefac66c`)
- Files copied unmodified from `PlusJakartaSans-2.7.1/ttf/` in that archive.

| File | SHA-256 |
|---|---|
| PlusJakartaSans-Regular.ttf | `6bcfbb10639b8a206b4f8a0a1a29459e7255b1481c95e20d587dd1f1a4b24646` |
| PlusJakartaSans-Medium.ttf | `8e60a920af7fcc9d9e2768aaa51c8595a1c72a9ff3da87c216a319023158ebf2` |
| PlusJakartaSans-SemiBold.ttf | `de75ddb3917c5a3f2b7d0cd65fcf63795710f2e1fd944199a73a01731e66fd43` |
| PlusJakartaSans-Bold.ttf | `14972f80fb151f32fb7129c6ad1893f6dd2a9d8bac30c40508c99e7f289b6682` |
| PlusJakartaSans-ExtraBold.ttf | `37f9ae473fd96337e942de37ae34042016853ec2c6fdf2d87e1d93e737041d49` |

The fonts are embedded at build time by the `expo-font` config plugin (see `app.config.ts`). On Android
pick the weight by family name (`PlusJakartaSans-Bold`), never with `fontWeight`.
