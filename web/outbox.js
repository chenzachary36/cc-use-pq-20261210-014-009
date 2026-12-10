// Only a descriptor is kept, never the submitted note or counts.
const prefix='trail-unconfirmed-';

function read(station) {
  try {
    const rows=JSON.parse(localStorage.getItem(prefix+station) ?? '[]');
    return Array.isArray(rows) ? rows.filter(row => row && typeof row.key === 'string'
      && typeof row.id === 'string' && (row.action === 'admit' || row.action === 'return')) : [];
  } catch { return []; }
}
function write(station,rows) {
  try {
    if (rows.length) localStorage.setItem(prefix+station,JSON.stringify(rows.slice(-8)));
    else localStorage.removeItem(prefix+station);
  } catch { /* storage unavailable: in-page retry still works */ }
}
export function remember(station,key,body) {
  write(station,[...read(station).filter(row => row.key !== key),{ key,id:body.id,action:body.action }]);
}
export function forget(station,key) {
  write(station,read(station).filter(row => row.key !== key));
}
export function outstanding(station) {
  return read(station);
}
