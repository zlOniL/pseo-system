/** Keep imported records intact; adapt their URLs when used in the local copy. */
export function localUrls(value: any): any {
  if (process.env.LOCAL_MODE !== 'true') return value;
  const map: Record<string,string> = JSON.parse(process.env.LOCAL_URL_MAP ?? '{}');
  const visit = (item: any): any => {
    if (typeof item === 'string') {
      let text=item.replace(/https?:\/\/[^/\s"'<>]+\.supabase\.(?:co|in)\/storage\/v1\/object\/public\/service-media\//g,
        `${process.env.MEDIA_PUBLIC_URL ?? 'http://pseo-media.localhost'}/service-media/`);
      for (const [source,target] of Object.entries(map)) {
        for(const protocol of ['https://','http://'])
          text=text.replaceAll(protocol+source+'/',target+'/');
        if(text==='https://'+source || text==='http://'+source) text=target;
      }
      return text;
    }
    if(Array.isArray(item)) return item.map(visit);
    if(item && typeof item==='object' && !(item instanceof Date))
      return Object.fromEntries(Object.entries(item).map(([key,entry])=>[key,visit(entry)]));
    return item;
  };
  return visit(value);
}
