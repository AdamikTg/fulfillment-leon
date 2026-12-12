import app from '../server.js';
const port=Number(process.env.PORT || 4173);
app.listen(port,'127.0.0.1',()=>console.log('Фулфилмент: http://127.0.0.1:'+port));
