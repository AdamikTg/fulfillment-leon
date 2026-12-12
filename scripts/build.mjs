import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
const output = 'dist/server';
await mkdir(output,{recursive:true});
const web = await build({entryPoints:['web/app.js'],bundle:true,splitting:true,format:'esm',target:'es2022',outdir:'dist/browser',write:false,minify:true});
const css=await readFile('web/style.css','utf8');
const fonts=[['golos-text','Golos Text',[400,500,600,700]]];
const assets={
  '/index.html':['text/html; charset=utf-8',await readFile('web/index.html')],
  '/mark.svg':['image/svg+xml',await readFile('web/mark.svg')],
};
for(const file of web.outputFiles) assets['/'+file.path.split('/').at(-1)]=['text/javascript; charset=utf-8',file.contents];
const faces=[];
for(const [id,family,weights] of fonts) {
  const source='node_modules/@fontsource/'+id;
  for(const weight of weights) {
    const declarations=await readFile(source+'/'+weight+'.css','utf8');
    for(const entry of declarations.matchAll(/@font-face\s*\{([^}]+)\}/g)) {
      const file=entry[1].match(/url\(\.\/files\/([^)]*\.woff2)\)/)?.[1];
      if(!file || !['latin','latin-ext','cyrillic','cyrillic-ext'].some(set=>file===id+'-'+set+'-'+weight+'-normal.woff2')) continue;
      const asset='/fonts/'+file;
      const unicodeRange=entry[1].match(/unicode-range:\s*([^;]+)/)?.[1];
      assets[asset]=['font/woff2',await readFile(source+'/files/'+file)];
      faces.push('@font-face{font-family:'+family+';font-weight:'+weight+';font-style:normal;font-display:swap;src:url('+asset+');unicode-range:'+unicodeRange+'}');
    }
  }
}
assets['/style.css']=['text/css; charset=utf-8',Buffer.from(faces.join('\n')+'\n'+css)];
const bytes=Object.entries(assets).map(([path,[type,data]])=>JSON.stringify(path)+':{type:'+JSON.stringify(type)+
  ',data:Uint8Array.from(atob('+JSON.stringify(Buffer.from(data).toString('base64'))+'), c=>c.charCodeAt(0))}');
const generated='export const assets={__proto__:null,'+bytes.join(',\n')+'};';
await build({
  entryPoints:['src/worker.js'],outfile:output+'/index.js',bundle:true,format:'esm',target:'es2022',minify:true,
  loader:{'.ttf':'binary'},
  plugins:[{name:'generated-assets',setup(build){
    build.onResolve({filter:/^\.\/assets\.js$/},()=>({path:'assets',namespace:'assets'}));
    build.onLoad({filter:/.*/,namespace:'assets'},()=>({contents:generated,loader:'js'}));
  }}],
});
