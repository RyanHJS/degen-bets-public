export function decimalOdds(value, format='decimal') {
  const odds=Number(value);
  if(!Number.isFinite(odds)) throw new Error('Enter a finite book price.');
  if(format==='american') {
    if(Math.abs(odds)<100) throw new Error('American odds must be +100 or higher, or −100 or lower.');
    return odds>0?1+odds/100:1+100/Math.abs(odds);
  }
  if(odds<=1) throw new Error('Decimal odds must be greater than 1.00.');
  return odds;
}

export function evaluateBet(samples, {market,side,line,decimal}) {
  if(!Array.isArray(samples)||!samples.length) throw new Error('This forecast has no score simulation.');
  if(market!=='moneyline'&&!Number.isFinite(line)) throw new Error('Enter a matching line for this market.');
  let wins=0,pushes=0;
  for(const [home,away] of samples) {
    let result;
    if(market==='moneyline') result=side==='home'?home-away:away-home;
    else if(market==='spread') result=(side==='home'?home-away:away-home)+line;
    else if(market==='total') result=side==='over'?home+away-line:line-home-away;
    else throw new Error('Unsupported market.');
    if(Math.abs(result)<1e-8) pushes++;
    else if(result>0) wins++;
  }
  const win=wins/samples.length,push=pushes/samples.length,loss=1-win-push;
  return {win,push,loss,settledWin:win+loss?win/(win+loss):null,
    fairDecimal:win?(1-push)/win:null,breakEven:1/decimal,
    ev:win*(decimal-1)-loss,monteCarloSE:Math.sqrt(win*(1-win)/samples.length),count:samples.length};
}

export function evaluateParlay(legs) {
  if(new Set(legs.map(leg=>leg.gameId)).size!==legs.length) throw new Error('Same-game legs are blocked. Choose a different game.');
  if(legs.some(leg=>!['moneyline','spread'].includes(leg.market))) throw new Error('This sandbox supports cross-game moneyline and spread legs only.');
  const product=fn=>legs.reduce((value,leg)=>value*fn(leg),1);
  const allWin=product(leg=>leg.risk.win),noLoss=product(leg=>leg.risk.win+leg.risk.push),allPush=product(leg=>leg.risk.push);
  return {allWin,loss:1-noLoss,allPush,reducedPayout:Math.max(0,noLoss-allWin-allPush),profit:noLoss-allPush,
    decimal:product(leg=>leg.decimal),ev:product(leg=>leg.risk.win*leg.decimal+leg.risk.push)-1};
}
