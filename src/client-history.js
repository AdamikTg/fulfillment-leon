export const validHistoryPage=page=>Number.isSafeInteger(page) && page>=0 && page<=500;

const chatRows=`
  SELECT p.number,to_timestamp((record.item->>'moment')::bigint) AS date,NULL::integer AS stage,'chat' AS source,
    record.item->>'quantity' AS quantity,record.item->>'unit' AS unit,NULL::text AS comment,record.item AS evidence,
    h.chat_id||':'||e.message_id||':'||(record.position-1) AS key,h.client_id,c.name AS client_name
  FROM pickup_history_chats h JOIN clients c ON c.id=h.client_id
  JOIN pickup_history_evidence e ON e.chat_id=h.chat_id
  CROSS JOIN LATERAL jsonb_array_elements(e.entries) WITH ORDINALITY AS record(item,position)
  LEFT JOIN pickup_history_links l ON l.chat_id=e.chat_id AND l.message_id=e.message_id AND l.position=record.position-1
  LEFT JOIN pickups p ON p.id=l.pickup_id
  WHERE h.consent='ready' AND record.item->>'kind'<>'opening'`;

export async function pendingHistory(db,page) {
  const {rows}=await db.query(chatRows+' AND l.pickup_id IS NULL ORDER BY date DESC,key DESC OFFSET $1 LIMIT 21',[page*20]);
  return {entries:rows.slice(0,20),next:rows.length>20?page+1:null};
}

export async function linkHistory(db,{chat,message,position,number}) {
  const {rowCount}=await db.query(`
    INSERT INTO pickup_history_links (chat_id,message_id,position,pickup_id)
    SELECT h.chat_id,e.message_id,$3::integer,p.id
    FROM pickup_history_chats h JOIN pickups p ON p.client_id=h.client_id AND p.number=$4
    JOIN pickup_history_evidence e ON e.chat_id=h.chat_id AND e.message_id=$2
    WHERE h.chat_id=$1 AND h.consent='ready' AND e.entries->$3::integer IS NOT NULL
      AND e.entries->$3::integer->>'kind'<>'opening' ON CONFLICT DO NOTHING`,[chat,message,position,number]);
  return rowCount>0;
}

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
      SELECT p.number,s.confirmed,s.stage,'system',CASE WHEN s.stage=4 THEN s.data->>'loadedQuantity' ELSE s.data->>'quantity' END,
        CASE WHEN s.stage IN (2,4) THEN p.unit END,
        concat_ws(' · ',nullif(s.data->>'comment',''),nullif(s.data->>'reason',''),nullif(s.data->>'work',''),
          nullif(s.data->>'destination',''),CASE WHEN nullif(s.data->>'tracking','') IS NOT NULL THEN 'Трек: '||(s.data->>'tracking') END),
        NULL,p.id::text
      FROM pickups p JOIN pickup_stages s ON s.pickup_id=p.id WHERE p.client_id=$1 AND s.stage<>3
      UNION ALL
      SELECT number,date,stage,source,quantity,unit,comment,evidence,key
      FROM (${chatRows} AND h.client_id=$1) telegram
    ) history ORDER BY date DESC,number DESC,stage DESC NULLS LAST,key DESC OFFSET $2 LIMIT 9`,[clientId,page*8]);
  return {name:client.name,entries:rows.slice(0,8),next:rows.length>8?page+1:null};
}
