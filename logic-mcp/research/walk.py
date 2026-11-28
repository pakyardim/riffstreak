import struct,sys
def walk(path):
    d=open(path,'rb').read(); o=0; out=[]
    while o+36<=len(d):
        tag=d[o:o+4].decode('latin1'); idx=struct.unpack_from('<H',d,o+18)[0]; size=struct.unpack_from('<I',d,o+28)[0]
        p=d[o+36:o+36+size]
        kind,slot=struct.unpack_from('<HH',p,4) if size>=8 else (None,None)
        name=p[0x78:0x78+16].split(b'\0')[0].decode('latin1') if kind==1 else ''
        out.append((o,tag,idx,size,kind,slot,name)); o+=36+size
    return d,out
if __name__=='__main__':
    for f in sys.argv[1:]:
        d,out=walk(f); print('==',f.split('/Patches/')[-1], len(d))
        for r in out: print('  ',r)
        print('   hdr', d[36:36+64].hex(' '))
