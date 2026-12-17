# CHUNITHM 历代定数档案

[打开日服谱面矩阵](https://unknnownnn003.github.io/chuni-const/)

日服档案收录到 Mate 末期。补齐 Mate 数据时，给更新脚本传入包含 A102、A103、A111、A112 的内层 `option` 目录。脚本使用已有的 Mate 目录快照，生成曲目数据和曲绘缩略图，需要 Pillow。

```powershell
python tools/update_mate.py "<option 目录>"
python tools/build.py
```
