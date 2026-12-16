import { workspace } from "../tests/workspace-fixture.mjs";
// Each run uses a fresh in-memory fixture. Only aggregate D1 metadata leaves this process.
let dispose;
const { db } = await workspace({
  after(fn) {
    dispose = fn;
  },
});
try {
  const measure = async (sql) => {
    const { meta } = await db.prepare(sql).all();
    return { bytes: meta.size_after, reads: meta.rows_read, writes: meta.rows_written };
  };
  const n = await measure("SELECT 1");
  const a = await measure(
    "WITH RECURSIVE ns(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ns WHERE i<1000) INSERT INTO assistant_turns(chat,provider,prompt,reply,created_at) SELECT printf('%036d',(i-1)/10), 'OpenAI',printf('%0200d',i),printf('%01000d',i),1800000000000+i FROM ns",
  );
  await measure(
    "WITH RECURSIVE ns(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ns WHERE i<1000) INSERT INTO assistant_commands SELECT printf('%036d',i), printf('%0200d',i),1800000000000+i FROM ns",
  );
  const c = await measure(
    "INSERT INTO assistant_changes(id,command_id,resource,record_id,label,before_json,after_json,verified) SELECT id,id,'tasks',id,'Synthetic task',json_object('body',printf('%0450d',rowid)),json_object('body',printf('%0450d',rowid+1)),1 FROM assistant_commands",
  );
  const list = await measure(
    "WITH chats AS (SELECT min(seq) first_seq,max(seq) last_seq FROM assistant_turns GROUP BY chat) SELECT turns.chat,substr(turns.prompt,1,72) title FROM chats JOIN assistant_turns turns ON turns.seq=chats.first_seq ORDER BY chats.last_seq DESC",
  );
  const max = await measure("SELECT coalesce(max(seq),0) AS seq FROM assistant_turns");
  const clear = await measure("DELETE FROM assistant_commands");
  console.log({
    turnGrowth: a.bytes - n.bytes,
    recoveryGrowth: c.bytes - a.bytes,
    chatListRowsRead: list.reads,
    markerRowsRead: max.reads,
    clearWrites: clear.writes,
  });
} finally {
  await dispose();
}
