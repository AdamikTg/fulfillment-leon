export const validHistoryPage=page=>Number.isSafeInteger(page) && page>=0 && page<=500;

export async function clientHistory(db,clientId,page=0) {
  const {rows:[client]}=await db.query('SELECT name FROM clients WHERE id=$1',[clientId]);
  if (!client) return null;
  const {rows}=await db.query(`
    SELECT * FROM (
      SELECT p.number,p.submitted AS date,0 AS stage,'system' AS source,
        NULL::text AS quantity,NULL::text AS unit,NULL::text AS comment,NULL::jsonb AS evidence,
        p.id::text AS key
      FROM pickups p WHERE p.client_id=$1 AND p.number IS NOT NULL
      UNION ALL
      SELECT p.number,p.collected,1,'system',p.quantity::text,p.unit,p.collected_comment,NULL,p.id::text
      FROM pickups p WHERE p.client_id=$1 AND p.collected IS NOT NULL
      UNION ALL
      SELECT p.number,s.confirmed,s.stage,'system',s.data->>'quantity',
        CASE WHEN s.stage=2 THEN p.unit END,
        concat_ws(' · ',nullif(s.data->>'comment',''),nullif(s.data->>'reason',''),nullif(s.data->>'work',''),
          nullif(s.data->>'destination',''),CASE WHEN nullif(s.data->>'tracking','') IS NOT NULL THEN 'Трек: '||(s.data->>'tracking') END),
        NULL,p.id::text
      FROM pickups p JOIN pickup_stages s ON s.pickup_id=p.id WHERE p.client_id=$1
      UNION ALL
      SELECT p.number,to_timestamp((e.entries->l.position->>'moment')::bigint),NULL,'chat',
        e.entries->l.position->>'quantity',e.entries->l.position->>'unit',NULL,e.entries->l.position,
        l.chat_id||':'||l.message_id||':'||l.position
      FROM pickups p JOIN pickup_history_links l ON l.pickup_id=p.id
      JOIN pickup_history_evidence e USING(chat_id,message_id) WHERE p.client_id=$1
    ) history ORDER BY date DESC,number DESC,stage DESC NULLS LAST,key DESC OFFSET $2 LIMIT 9`,[clientId,page*8]);
  return {name:client.name,entries:rows.slice(0,8),next:rows.length>8?page+1:null};
}
