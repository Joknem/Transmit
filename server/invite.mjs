import { invite, openStore } from "./store.mjs";
process.umask(0o077);
const db = openStore("data");
const ip = process.argv[2];
if (!ip || !/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error("传入服务器公网 IPv4 地址");
console.log(ip + ":" + invite(db));
db.close();
