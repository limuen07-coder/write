const socket=io();
let state=null, roomCode=null, me=null, stories=[], storyIndex=0, revealPlayed=false;
const $=id=>document.getElementById(id);
function show(id){document.querySelectorAll(".screen").forEach(x=>x.classList.remove("active"));$(id).classList.add("active")}
function toast(t){$("toast").textContent=t;$("toast").classList.add("show");setTimeout(()=>$("toast").classList.remove("show"),2400)}
function err(res){if(!res?.ok)toast(res?.error||"操作失败")}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#039;"}[m]))}
$("create").onclick=()=>{const name=$("name").value.trim();socket.emit("createRoom",{name},res=>{err(res);if(res?.ok){roomCode=res.code;me=name||"玩家";show("lobby")}})}
$("join").onclick=()=>{const name=$("name").value.trim(),code=$("roomCode").value.trim();socket.emit("joinRoom",{name,code},res=>{err(res);if(res?.ok){roomCode=res.code;me=name||"玩家";show("lobby")}})}
$("ready").onclick=()=>socket.emit("toggleReady");
$("start").onclick=()=>socket.emit("startGame",res=>err(res));
$("leave").onclick=()=>location.reload();
$("text").addEventListener("input",()=>{$("charCount").textContent=$("text").value.length+" 字"});
$("submit").onclick=()=>{
  const confirmed=$("submit").dataset.confirmed==="1";
  if(confirmed){
    socket.emit("unsubmit",res=>{
      if(!res?.ok)return err(res);
      $("submit").dataset.confirmed="0";
      $("submit").textContent="完成 →";
      $("submit").classList.remove("cancelSubmit");
      $("text").disabled=false;
      $("waiting").classList.add("hidden");
      $("text").value=res.text||"";
      $("charCount").textContent=$("text").value.length+" 字";
      $("text").focus();
    });
    return;
  }
  const text=$("text").value.trim();
  if(!text)return toast("先写点内容吧。");
  socket.emit("submit",{text},res=>{
    if(!res?.ok)return err(res);
    $("submit").dataset.confirmed="1";
    $("submit").textContent="取消确认";
    $("submit").classList.add("cancelSubmit");
    $("text").disabled=true;
    $("waiting").classList.remove("hidden");
    $("waitText").textContent="如果还想修改，点击「取消确认」即可继续编辑。";
  });
};

socket.on("roomState",r=>{
 state=r; roomCode=r.code;
 $("codeText").textContent=r.code;$("playerCount").textContent=r.players.length;
 $("players").innerHTML=r.players.map((p,i)=>`<div class="player"><div class="playerName"><span class="avatar">${escapeHtml((p.name||"玩").slice(0,1))}</span><span>${escapeHtml(p.name)} ${p.id===r.hostId?"👑":""}</span></div><span class="pill ${p.ready?"readyPill":""}">${p.ready?"✓ 已准备":"等待中"}</span></div>`).join("");
 const mine=r.players.find(p=>p.id===socket.id);
 $("submitCount").textContent=`${r.players.filter(p=>p.submitted).length} / ${r.players.length}`;
 if(r.phase==="lobby"){
   show("lobby"); $("ready").textContent=mine?.ready?"取消准备":"准备好了";
   const isHost=r.hostId===socket.id; $("start").classList.toggle("hidden",!isHost);
   $("lobbyHint").textContent=isHost?"所有人准备后，就可以开始。":"等待房主开始游戏。";
 } else if(r.phase==="writing") show("writing");
});
socket.on("roundStarted",d=>{
 show("writing");
 $("roundLabel").textContent=`第 ${d.round} / ${d.totalRounds} 轮`;
 $("roundBadge").textContent=String(d.round).padStart(2,"0");
 $("prompt").textContent=d.prompt;
 $("text").value="";
 $("text").disabled=false;
 $("submit").disabled=false;
 $("submit").dataset.confirmed="0";
 $("submit").textContent="完成 →";
 $("submit").classList.remove("cancelSubmit");
 $("waiting").classList.add("hidden");

 const box=$("storyToContinue");
 if(d.story && d.story.segments?.length){
   box.classList.remove("hidden");
   box.innerHTML=`<div class="receivedLabel">你收到的故事</div>`+
     d.story.segments.map(seg=>`<div class="receivedSegment"><div class="author">${escapeHtml(seg.authorName)}</div><div class="body">${escapeHtml(seg.text)}</div></div>`).join("");
 }else{
   box.classList.add("hidden");
   box.innerHTML="";
 }
});
socket.on("roundComplete",()=>toast("所有人完成！故事正在重新洗牌……"));
socket.on("gameFinished",d=>{
  // Server sends stories in immutable original order.
  // Keep that order; never sort by author or reception order on the client.
  stories=(d.stories||[]).slice().sort((a,b)=>(a.index||0)-(b.index||0));
  stories.forEach(story=>{
    story.segments=(story.segments||[]).slice().sort((a,b)=>
      (a.round||0)-(b.round||0)
    );
  });
  showReveal();
});
socket.on("playerLeft",()=>toast("有玩家离开了房间。"));
function showReveal(){
 show("reveal");storyIndex=0;revealPlayed=false;
 $("storyNumber").textContent=`故事 1 / ${stories.length}`;
 $("hostBadge").textContent=state?.hostId===socket.id?"👑 你是房主 · 控制播放":"";
 $("revealContent").innerHTML="";
 $("playReveal").classList.remove("hidden");
 $("nextStory").classList.add("hidden");
 $("restartGame").classList.add("hidden");
}
$("playReveal").onclick=()=>playStory();
$("nextStory").onclick=()=>{
 if(state?.hostId!==socket.id)return toast("只有房主可以切换故事。");
 storyIndex++;
 if(storyIndex>=stories.length){showGameEnd();return;}
 revealPlayed=false;
 $("storyNumber").textContent=`故事 ${storyIndex+1} / ${stories.length}`;
 $("revealContent").innerHTML="";
 $("playReveal").classList.remove("hidden");
 $("nextStory").classList.add("hidden");
};
$("restartGame").onclick=()=>{
 if(state?.hostId!==socket.id)return toast("只有房主可以开始新的一局。");
 socket.emit("restartGame",res=>{if(!res?.ok)return err(res);});
};
function showGameEnd(){
 $("storyNumber").textContent="THE END";
 $("revealContent").innerHTML=`<div class="finalCard"><div class="finalIcon">✦</div><div class="eyebrow">ALL STORIES REVEALED</div><div class="finalTitle">今晚的故事，完成了。</div><div class="finalSub">${stories.length} 个故事 · 每个人都留下了一段</div></div>`;
 $("playReveal").classList.add("hidden");
 $("nextStory").classList.add("hidden");
 if(state?.hostId===socket.id) $("restartGame").classList.remove("hidden");
}
socket.on("gameRestarted",()=>{
 $("restartGame").classList.add("hidden");
 show("lobby");
 toast("新的一局已经准备好了！");
});

function playStory(){
 if(state?.hostId!==socket.id)return toast("只有房主可以控制播放。");
 if(revealPlayed)return;
 revealPlayed=true;$("playReveal").classList.add("hidden");
 const story=stories[storyIndex],content=$("revealContent");content.innerHTML="";
 story.segments.forEach((seg,i)=>{
   setTimeout(()=>{
     const el=document.createElement("article");el.className="segment";
     el.innerHTML=`<div class="author">${escapeHtml(seg.authorName)}</div><div class="body">${escapeHtml(seg.text)}</div>`;
     content.appendChild(el);el.scrollIntoView({behavior:"smooth",block:"center"});
     if(i===story.segments.length-1)setTimeout(()=>$("nextStory").classList.remove("hidden"),900);
   },i*3200);
 });
}
