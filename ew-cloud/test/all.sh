#!/data/data/com.dsharnessmobile.shell/files/usr/bin/bash
# 一次跑完三套测试（都在临时目录/临时端口，不碰正式数据）
set -u
cd "$(dirname "$0")/.." || exit 1
f=0
echo "▶ 接口层"
node test/e2e.mjs || f=1
echo "▶ 界面层"
node test/ui-e2e.mjs || f=1
echo "▶ 服务端地址"
node test/ui-serveraddr.mjs || f=1
rm -rf ~/ew-cloud-test ~/ew-ui-serve ~/ew-srvA ~/ew-srvB \
  /storage/emulated/0/Download/dsh/ew-cloud-test-data* \
  /storage/emulated/0/Download/dsh/ew-ui-data \
  /storage/emulated/0/Download/dsh/ew-srvA-data /storage/emulated/0/Download/dsh/ew-srvB-data
if [ "$f" = 0 ]; then echo "✅ 全部通过"; else echo "❌ 有失败项"; fi
exit "$f"
