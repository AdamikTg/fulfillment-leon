import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
const pages = process.argv.includes('--pages');
const output = 'dist/server';
const web = await build({entryPoints:['web/app.js'],bundle:true,splitting:true,format:'esm',target:'es2022',outdir:'dist/browser',write:false,minify:true,define:{__GITHUB_PAGES__:String(pages)}});
const css=await readFile('web/style.css','utf8');
const index=await readFile('web/index.html','utf8');
const fonts=[['golos-text','Golos Text',[400,500,600,700]]];
const assets={
  '/index.html':['text/html; charset=utf-8',pages?index.replaceAll('="/','="./'):index],
  '/mark.svg':['image/svg+xml',await readFile('web/mark.svg')],
};
for(const file of web.outputFiles) assets['/'+basename(file.path)]=['text/javascript; charset=utf-8',file.contents];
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
      faces.push('@font-face{font-family:'+family+';font-weight:'+weight+';font-style:normal;font-display:swap;src:url('+(pages?'.':'')+asset+');unicode-range:'+unicodeRange+'}');
    }
  }
}
assets['/style.css']=['text/css; charset=utf-8',Buffer.from(faces.join('\n')+'\n'+css)];
if(!pages) {
  // OCR assets are served from this site. Waybills stay in the user's browser.
  for(const [name,file,type] of [
    ['tesseract.js','tesseract.js/dist/tesseract.min.js','text/javascript; charset=utf-8'],
    ['worker.js','tesseract.js/dist/worker.min.js','text/javascript; charset=utf-8'],
    ['core.wasm.js','tesseract.js-core/tesseract-core-lstm.wasm.js','text/javascript; charset=utf-8'],
    ['rus.traineddata.gz','@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz','application/gzip'],
    ['pdf.mjs','pdfjs-dist/legacy/build/pdf.min.mjs','text/javascript; charset=utf-8'],
    ['pdf.worker.mjs','pdfjs-dist/legacy/build/pdf.worker.min.mjs','text/javascript; charset=utf-8'],
  ]) assets['/ocr/'+name]=[type,await readFile('node_modules/'+file)];
}
if(pages) {
  for(const [path,[,data]] of Object.entries(assets)) {
    const file=join('dist/pages',path.slice(1));
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,data);
  }
  process.exit(0);
}
await mkdir(output,{recursive:true});
const bytes=Object.entries(assets).map(([path,[type,data]])=>JSON.stringify(path)+':{type:'+JSON.stringify(type)+
  ',get data(){return Buffer.from('+JSON.stringify(Buffer.from(data).toString('base64'))+', "base64")}}');
const generated='export const assets={__proto__:null,'+bytes.join(',\n')+'};';
await build({
  entryPoints:{index:'src/worker.js'},outdir:output,bundle:true,splitting:true,format:'esm',target:'es2022',minify:true,
  loader:{'.ttf':'binary'},
  plugins:[{name:'generated-assets',setup(build){
    build.onResolve({filter:/^\.\/assets\.js$/},()=>({path:'assets',namespace:'assets'}));
    build.onLoad({filter:/.*/,namespace:'assets'},()=>({contents:generated,loader:'js'}));
  }}],
});
