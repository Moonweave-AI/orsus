// Computes the WCAG table embedded in src/theme-next/tokens.css. Run: node contrast.mjs [--write]
import { readFileSync, writeFileSync } from 'node:fs'
const hex=h=>{h=h.replace('#','');return [0,2,4].map(i=>parseInt(h.slice(i,i+2),16))}
const lin=c=>{c/=255;return c<=.03928?c/12.92:((c+.055)/1.055)**2.4}
const L=([r,g,b])=>.2126*lin(r)+.7152*lin(g)+.0722*lin(b)
const over=(fg,a,bg)=>fg.map((v,i)=>v*a+bg[i]*(1-a))
const cr=(a,b)=>{const x=L(a),y=L(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
const T={
 light:{canvas:'#F6F5F1',surface:'#FFFFFF',sunken:'#EFEEE9',elev:'#FFFFFF',ink:[27,26,23],t:['#1B1A17','#57554E','#6F6C64'],dis:'#8A877E',
  acc:'#3F44D1',accfill:'#3F44D1',soft:'#ECEDFB',on:'#FFFFFF',prim:'#1B1A17',primt:'#FFFFFF',
  st:{agent:['#6A3FC4','#F0EAFB'],success:['#17754A','#E3F5EA'],warning:['#8A5A0B','#FFF1D6'],danger:['#C42B2F','#FDECEA'],info:['#1F63B5','#E6F0FB']},
  dots:{idle:'#8F8C83','warning dot':'#C97A06','agent ring':'#8B5CF6'},ring:['#3F44D1',.70],outline:.52,
  presets:{indigo:['#3F44D1','#3F44D1','#ECEDFB'],violet:['#7A3FD6','#7A3FD6','#F1EAFC'],teal:['#0F766E','#0F766E','#E0F4F1'],green:['#16722F','#16722F','#E3F5E8'],amber:['#9A5B00','#9A5B00','#FFF0D1'],rose:['#C2255C','#C2255C','#FDE8EF']}},
 dark:{canvas:'#0F0F10',surface:'#171718',sunken:'#121213',elev:'#202022',ink:[255,255,255],t:['#EDEDEC','#A5A5A3','#8F8F8D'],dis:'#6B6B69',
  acc:'#9DA1FF',accfill:'#5B60F0',softA:['#5B60F0',.16],on:'#FFFFFF',prim:'#EDEDEC',primt:'#0F0F10',
  st:{agent:['#BE9CFF'],success:['#5FC88A'],warning:['#F2B24C'],danger:['#FF7B70'],info:['#6AB6FF']},
  dots:{idle:'#7A7A78','warning dot':'#F2B24C','agent ring':'#BE9CFF'},ring:['#9DA1FF',.70],outline:.40,
  presets:{indigo:['#9DA1FF','#5B60F0'],violet:['#C2A5FF','#7C4DE0'],teal:['#4FD1C5','#0D7C73'],green:['#6FD08C','#1A7A3D'],amber:['#F2B24C','#A86400'],rose:['#FF8DB0','#D12F69']}}}
const rows=[];let fails=0
const add=(th,name,r,min)=>{const ok=r>=min-1e-9;if(!ok)fails++;rows.push(`${th.padEnd(5)} ${name.padEnd(46)} ${r.toFixed(2).padStart(5)}  >=${String(min).padEnd(3)} ${ok?'ok':'FAIL'}`)}
for(const [th,V] of Object.entries(T)){
 const S=hex(V.surface),C=hex(V.canvas),U=hex(V.sunken),E=hex(V.elev)
 ;['text-1','text-2','text-3'].forEach((n,i)=>{const f=hex(V.t[i]);add(th,`${n} on surface`,cr(f,S),4.5);add(th,`${n} on canvas`,cr(f,C),4.5);add(th,`${n} on sunken`,cr(f,U),4.5);add(th,`${n} on elevated`,cr(f,E),4.5)})
 add(th,'placeholder = text-3 on surface',cr(hex(V.t[2]),S),4.5)
 add(th,'disabled text (exempt) on surface',cr(hex(V.dis),S),3)
 add(th,'accent text on surface',cr(hex(V.acc),S),4.5);add(th,'accent text on canvas',cr(hex(V.acc),C),4.5)
 const softBg=V.soft?hex(V.soft):over(hex(V.softA[0]),V.softA[1],S)
 add(th,'accent text on accent-soft',cr(hex(V.acc),softBg),4.5)
 add(th,'white text on accent fill',cr(hex(V.on),hex(V.accfill)),4.5)
 add(th,'primary button label on ink fill',cr(hex(V.primt),hex(V.prim)),4.5)
 for(const [n,[fg,soft]] of Object.entries(V.st)){const f=hex(fg);add(th,`${n} text on surface`,cr(f,S),4.5);add(th,`${n} text on canvas`,cr(f,C),4.5);const sb=soft?hex(soft):over(f,.16,S);add(th,`${n} text on its soft fill`,cr(f,sb),4.5)}
 for(const [n,h] of Object.entries(V.dots)) add(th,`${n} on surface (graphic)`,cr(hex(h),S),3)
 add(th,'control outline (switch/checkbox/radio)',cr(over(V.ink,V.outline,S),S),3)
 add(th,'focus ring on surface',cr(over(hex(V.ring[0]),V.ring[1],S),S),3)
 add(th,'focus ring on canvas',cr(over(hex(V.ring[0]),V.ring[1],C),C),3)
 for(const [n,p] of Object.entries(V.presets)){add(th,`accent ${n}: text on surface`,cr(hex(p[0]),S),4.5);add(th,`accent ${n}: white on fill`,cr(hex('#FFFFFF'),hex(p[1])),4.5);if(p[2])add(th,`accent ${n}: text on soft`,cr(hex(p[0]),hex(p[2])),4.5)}
}
console.log(rows.join('\n'));console.log('FAILS',fails)
if(process.argv.includes('--write')){
 const p='src/theme-next/tokens.css';let s=readFileSync(p,'utf8')
 s=s.replace(/ \* @@CONTRAST@@|(?: \*   (?:light|dark ) .*\n)+/,' * @@CONTRAST@@')
 s=s.replace(' * @@CONTRAST@@',rows.map(r=>' *   '+r).join('\n')+'\n *   result: '+(fails?fails+' failing pairs':'every pair meets its target (0 failures)'))
 writeFileSync(p,s)}
