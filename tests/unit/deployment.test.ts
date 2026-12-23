import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
const read=(path:string)=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
it("keeps the worker loader in production dependencies",()=>{
 const pkg=JSON.parse(read("package.json"));
 expect(pkg.dependencies.tsx).toBeTruthy();expect(pkg.devDependencies.tsx).toBeUndefined();
 expect(read("deploy/systemd/tender-calendar-worker.service")).toContain("/usr/bin/node --import tsx worker/index.ts");
});
it("isolates services and binds web to loopback",()=>{
 for(const name of ["web","worker"]){const unit=read("deploy/systemd/tender-calendar-"+name+".service");
 expect(unit).toContain("User=tender-calendar");expect(unit).toContain("EnvironmentFile=/etc/tender-calendar/tender-calendar.env");
 expect(unit).toContain("Restart=always");expect(unit).toContain("NoNewPrivileges=true");}
 expect(read("deploy/systemd/tender-calendar-web.service")).toContain("--hostname 127.0.0.1 --port 3000");
});
it("redacts query logging and limits health probes at the edge",()=>{
 const config=read("deploy/nginx/tender-calendar.conf");const proxy=read("deploy/nginx/tender-calendar-proxy.conf");
 expect(config).toContain("access_log off;");expect(config).toContain("error_log /dev/null;");
 expect(config).toContain("limit_req zone=tender_health");
 const format=config.split("\n").find(line=>line.startsWith("log_format"))!;
 expect(format).not.toContain("$request ");expect(format).not.toContain("$request_uri");expect(format).not.toContain("$args");
 expect(proxy).toContain("proxy_set_header X-Forwarded-Proto https;");expect(proxy).toContain("proxy_buffering off;");
});
