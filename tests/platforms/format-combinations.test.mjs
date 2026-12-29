import {dataToWecomMessage} from '../../packages/wecom/src/format.ts';
import {dataToDouyinContent} from '../../packages/douyinbot/src/format.ts';
import {dataToBridgeMessage} from '../../packages/douyin/src/format.ts';
import {formatToItemList} from '../../packages/wechat-clawbot/src/sends.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import axios from 'axios';
import Telegram from 'node-telegram-bot-api';
import {Format,ResultCode} from 'alemonjs';
import {sendTelegram} from '../../packages/telegram/src/send.ts';
import {sendchannel} from '../../packages/discord/src/send.ts';
import {DCAPI} from '../../packages/discord/src/sdk/api.ts';
import {sendFormat} from '../../packages/wechat/src/send.ts';
import {sendToRoom} from '../../packages/bubble/src/send.ts';
import {sendKook} from '../../packages/kook/src/send.ts';

const image=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
const other=Buffer.concat([image,Buffer.from('second')]);
const keys=()=>Format.createButtonGroup().addButton('查询','/query').addButton('网页','https://example.org',{type:'link',rawData:{}});
const mixed=()=>Format.create().addText('标题').addImage(image).addImage(other).addButtonGroup(keys()).value;

test('Telegram and Discord SDK requests retain images and keyboard data',async t=>{
  const calls=[];
  const server=createServer(async(req,res)=>{
    const bytes=[];
    for await (const part of req)bytes.push(part);
    const url=new URL(req.url,'http://localhost');
    calls.push({url,body:Buffer.concat(bytes)});
    res.setHeader('Content-Type','application/json');
    res.setHeader('Connection','close');
    res.end(JSON.stringify({ok:true,result:url.pathname.endsWith('sendMediaGroup')?[{message_id:1},{message_id:2}]:{message_id:1}}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const discord=new DCAPI();
  discord.request=async options=>(await axios({...options,baseURL:origin,proxy:false})).data;
  const [result]=await sendchannel(discord,{channel_id:'g'},mixed());
  assert.equal(result.code,ResultCode.Ok);
  const raw=calls[0].body.toString();
  assert.match(raw,/files\[0\]/);
  assert.match(raw,/files\[1\]/);
  assert(raw.includes('second') && raw.includes('标题') && raw.includes('image-1.png'));
  assert(raw.includes('"custom_id":"/query"') && raw.includes('"url":"https://example.org"'));

  const telegram=new Telegram('local',{baseApiUrl:origin,polling:false});
  for(const action of ['message.send','message.send.channel','message.send.user','message.send.target']){
    const format=Format.create().addText('标题').addImage(image).addButtonGroup(keys()).value;
    const [receipt]=await sendTelegram(telegram,12,format,false,action);
    assert.equal(receipt.code,ResultCode.Ok,receipt.message);
    const {url,body}=calls.at(-1);
    assert(url.pathname.endsWith('/sendPhoto'));
    assert(body.includes(image));
    assert.equal(url.searchParams.get('caption'),'标题');
    const row=JSON.parse(url.searchParams.get('reply_markup')).inline_keyboard[0];
    assert.equal(row[0].callback_data,'/query');
    assert.equal(row[1].url,'https://example.org');
  }
  const album=await sendTelegram(telegram,12,mixed().slice(0,-1));
  assert.equal(album.length,2);
  assert(calls.at(-1).body.includes(other));
  const before=calls.length;
  for(const invalid of [mixed(),Format.create().addButtonGroup(Format.createButtonGroup().addButton('超长','测'.repeat(22))).value]){
    const [failed]=await sendTelegram(telegram,12,invalid);
    assert.equal(failed.code,ResultCode.Fail);
  }
  assert.equal(calls.length,before);
});

test('Bubble preserves all attachments, legacy button groups and upload failures',async()=>{
  const items=mixed();
  items.at(-1).type='ButtonGroup';
  const messages=[];
  const client={uploadFile:async data=>({data:{file:{size:data.length}}}),sendMessage:async(_,msg)=>messages.push(msg)};
  const [res]=await sendToRoom(client,{channel_id:'g'},items);
  assert.equal(res.code,ResultCode.Ok);
  assert.deepEqual(messages[0].attachments.map(x=>x.size),[image.length,other.length]);
  assert.match(messages[0].content,/query/);
  client.uploadFile=async()=>({data:{}});
  const [failure]=await sendToRoom(client,{channel_id:'g'},items);
  assert.equal(failure.code,ResultCode.Fail);
  assert.equal(messages.length,1);
});

test('WeChat and KOOK keep text, both images and readable buttons in order',async()=>{
  const pieces=await sendFormat({say:async value=>typeof value==='string'?value:await value.toBuffer()},mixed());
  assert.deepEqual(pieces.slice(0,3),['标题',image,other]);
  assert.match(pieces[3],/查询.*https:\/\/example.org/);
  const sent=[];
  const res=await sendKook(mixed(),false,async ([item])=>item.value,async (type,content)=>sent.push([type,content]),'test');
  assert.equal(res.length,4);
  assert.deepEqual(sent.map(([type])=>type),[9,2,2,9]);
  assert.match(sent[3][1],/查询/);
  const [fail]=await sendKook(mixed(),false,async()=>null,async()=>sent.push('unexpected'),'test');
  assert.equal(fail.code,ResultCode.Fail);
  assert.equal(sent.length,4);
});

test('text-only button fallbacks retain labels for both Format spellings',async()=>{
  for(const type of ['BT.group','ButtonGroup']){
    const group=[{...keys().value,type}];
    const label='[查询] [网页]';
    assert.equal(dataToWecomMessage(group).text.content,label);
    assert.equal(dataToDouyinContent(group).text.content,label);
    assert.equal(dataToBridgeMessage(group).segments[0].text,label);
    assert.equal((await formatToItemList(group,'test',{},{}))[0].text_item.text,label);
    assert.equal(dataToBridgeMessage(group,true).text,'');
    assert.equal(dataToWecomMessage(group,true).text.content,'');
    assert.equal(dataToDouyinContent(group,true).text.content,'');
  }
});
