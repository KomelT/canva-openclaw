import{access}from'node:fs/promises';
export async function verifyPeerMarkers(markers){for(const [label,path]of markers){try{await access(path)}catch{console.error(`Required peer test did not produce its success marker (${label}): ${path}`);return 1}}return 0}
