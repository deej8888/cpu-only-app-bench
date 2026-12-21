// Keep the test server on its own loopback port with no outbound sockets.
const net=require('node:net')
const listen=net.Server.prototype.listen
net.Server.prototype.listen=function(...args) {
  const a=args[0]
  const port=typeof a==='object'?a.port:a
  const host=typeof a==='object'?a.host:args[1]
  if (host!=='127.0.0.1'||Number(port)!==Number(process.env.PORT)) throw Error('Listen on 127.0.0.1 using the provided PORT')
  return listen.apply(this,args)
}
net.Socket.prototype.connect=function(){throw Error('Outbound connections disabled')}
