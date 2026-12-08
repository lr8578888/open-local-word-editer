#!/data/data/com.dsharnessmobile.shell/files/usr/bin/bash
# ============================================================================
#  ew-cloud 服务端控制脚本
#    ./start.sh start     启动（后台常驻）
#    ./start.sh stop      停止
#    ./start.sh restart   重启
#    ./start.sh status    看是否在跑
#    ./start.sh url       打印局域网访问地址
#    ./start.sh log       跟踪日志
#    ./start.sh port 9000 改端口后重启
#    ./start.sh storage   看当前存储目录
# ============================================================================
set -u
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE="$(command -v node)"
PIDF="$APP_DIR/server.pid"
LOGF="$APP_DIR/server.log"
CONF="$APP_DIR/config.json"

c_ok()  { printf '\033[32m%s\033[0m\n' "$*"; }
c_warn(){ printf '\033[33m%s\033[0m\n' "$*"; }
c_err() { printf '\033[31m%s\033[0m\n' "$*"; }

running() {
  [ -f "$PIDF" ] || return 1
  local pid; pid="$(cat "$PIDF" 2>/dev/null)"
  [ -n "${pid:-}" ] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  return 0
}

lan_urls() {
  "$NODE" -e '
    const os=require("os");
    let port=8730, cfg={};
    try{ cfg=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); }catch{}
    if(cfg.port) port=cfg.port;
    const out=[];
    for(const k of Object.keys(os.networkInterfaces()))
      for(const ni of (os.networkInterfaces()[k]||[]))
        if(ni.family==="IPv4" && !ni.internal) out.push(`http://${ni.address}:${port}/`);
    console.log(out.join("\n"));
  ' "$CONF"
}

do_start() {
  if running; then c_warn "服务已经在运行（pid $(cat "$PIDF")）"; do_status; return 0; fi
  mkdir -p "$APP_DIR"
  # setsid 让服务脱离当前会话，关掉终端/退出 shell 也不会被带走
  if command -v setsid >/dev/null 2>&1; then
    setsid "$NODE" "$APP_DIR/server.mjs" >>"$LOGF" 2>&1 </dev/null &
  else
    nohup "$NODE" "$APP_DIR/server.mjs" >>"$LOGF" 2>&1 </dev/null &
  fi
  echo $! >"$PIDF"
  sleep 1.2
  if running; then
    c_ok "已启动（pid $(cat "$PIDF")）"
    do_status
  else
    c_err "启动失败，最近日志："; tail -n 20 "$LOGF"; rm -f "$PIDF"; return 1
  fi
}

do_stop() {
  if ! running; then c_warn "服务没在运行"; rm -f "$PIDF"; return 0; fi
  local pid; pid="$(cat "$PIDF")"
  kill "$pid" 2>/dev/null
  for i in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.15; done
  kill -9 "$pid" 2>/dev/null
  rm -f "$PIDF"
  c_ok "已停止"
}

do_status() {
  local port root
  port="$("$NODE" -e 'let p=8730;try{p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).port||8730}catch{};console.log(p)' "$CONF")"
  root="$("$NODE" -e 'let r="/storage/emulated/0/Download/dsh/ew-cloud-data";try{r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).storageRoot||r}catch{};console.log(r)' "$CONF")"
  if running; then c_ok "运行中 · pid $(cat "$PIDF") · 端口 $port"; else c_warn "未运行"; fi
  echo "存储目录：$root"
  echo "本机访问：http://127.0.0.1:$port/"
  local urls; urls="$(lan_urls)"
  if [ -n "$urls" ]; then echo "局域网访问："; echo "$urls" | sed 's/^/  /'; else c_warn "未检测到局域网 IPv4 地址（请确认已连 Wi-Fi）"; fi
  if [ -d "$root" ]; then
    echo "已用空间：$(du -sh "$root" 2>/dev/null | cut -f1)"
  fi
}

case "${1:-start}" in
  start)   do_start ;;
  stop)    do_stop ;;
  restart) do_stop; sleep 0.4; do_start ;;
  status)  do_status ;;
  url)     lan_urls ;;
  log)     tail -n 60 -f "$LOGF" ;;
  port)
    newp="${2:-}"
    if ! [[ "${newp:-}" =~ ^[0-9]{2,5}$ ]]; then c_err "用法：./start.sh port 9000"; exit 1; fi
    "$NODE" -e '
      const fs=require("fs"),f=process.argv[1];
      let c={};try{c=JSON.parse(fs.readFileSync(f,"utf8"))}catch{}
      c.port=Number(process.argv[2]);
      fs.writeFileSync(f, JSON.stringify(c,null,2));
      console.log("端口已改为 "+c.port);
    ' "$CONF" "$newp"
    do_stop; sleep 0.3; do_start
    ;;
  storage)
    "$NODE" -e 'let r="/storage/emulated/0/Download/dsh/ew-cloud-data";try{r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).storageRoot||r}catch{};console.log(r)' "$CONF"
    ;;
  client)
    "$NODE" "$APP_DIR/tools/make-client.mjs"
    ;;
  *) echo "用法：./start.sh {start|stop|restart|status|url|log|port <n>|storage|client}"; exit 1 ;;
esac
