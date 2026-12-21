const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export function createAdminSecurity(sb, root, onReady) {
  let busy=false, active=false, pendingFactor=null, generation=0
  const rpc=async name=>{const {data,error}=await sb.rpc(name);if(error)throw error;return data}
  const frame=(title,body)=>{
    root.innerHTML=`<h2 class="text-xl font-semibold mb-4">${title}</h2>${body}<p id="security-error" role="alert" class="text-sm text-red-700 mt-4"></p><button type="button" id="security-signout" class="underline text-sm mt-4">Sign out</button>`
    root.querySelector('#security-signout').onclick=()=>sb.auth.signOut()
  }
  const error=e=>{const el=root.querySelector('#security-error');if(el)el.textContent=e.message||'Please try again.'}
  function showError(e){frame('Unable to verify access','<button type="button" id="security-retry" class="btn-primary px-4 py-2 rounded-lg">Try again</button>');error(e);root.querySelector('#security-retry').onclick=async()=>{try{if(await check())await onReady()}catch(e){error(e)}}}
  async function factors(){const {data,error}=await sb.auth.mfa.listFactors();if(error)throw error;return data.totp||[]}
  async function check(){
    const status=await rpc('admin_security_status')
    if(status.allowed)return true
    await challenge(status)
    return false
  }
  async function challenge(status){
    active=true
    const available=await factors()
    if(!available.length){frame('Authenticator recovery needed','<p>Your admin account still requires MFA. Use your backed-up authenticator, or recover access through the Supabase project owner. Email sign-in cannot bypass this protection.</p>');return}
    frame('Verify your sign-in',`<form id="security-verify"><label for="security-factor">Authenticator</label><select id="security-factor" class="input w-full px-3 py-2 mb-4">${available.map(f=>`<option value="${escape(f.id)}">${escape(f.friendly_name||'Authenticator')}</option>`).join('')}</select>${codeField()}<button class="btn-primary w-full px-4 py-3 rounded-lg">Continue</button></form>`)
    root.querySelector('form').onsubmit=e=>verify(e,root.querySelector('#security-factor').value,false)
  }
  function codeField(){return '<label for="security-code">Six-digit authenticator code</label><input id="security-code" class="input w-full px-3 py-3 mb-4" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>'}
  async function verify(event,factorId,enable){
    event.preventDefault(); if(busy)return
    busy=true;const version=generation;const button=event.target.querySelector('button');button.disabled=true
    try {
      const {error:verificationError}=await sb.auth.mfa.challengeAndVerify({factorId,code:root.querySelector('#security-code').value.trim()})
      if(verificationError)throw verificationError
      if(version!==generation)return
      pendingFactor=null
      if(enable)await rpc('admin_enable_mfa')
      const status=await rpc('admin_security_status')
      if(!status.allowed)throw new Error('Verification is not complete. Please try again.')
      root.innerHTML=''; active=false; await onReady()
    }catch(e){error(e)}finally{busy=false;button.disabled=false}
  }
  async function open(){
    active=true
    try {
      const status=await rpc('admin_security_status')
      if(!status.allowed){await challenge(status);return}
      frame('Admin security',`<p class="mb-4">${status.required?'Authenticator protection is on.':'Authenticator protection is not enabled yet.'}</p><p class="text-sm mb-4">Keep your authenticator backed up or save it on a second trusted device before enabling protection. Your password and email sign-in remain the first step.</p><button id="security-enrol" class="btn-primary w-full px-4 py-3 rounded-lg">${status.required?'Add another authenticator':'Set up authenticator'}</button><button id="security-back" class="underline text-sm mt-4">Back to dashboard</button>`)
      root.querySelector('#security-back').onclick=()=>{active=false;root.innerHTML='';return onReady()}
      root.querySelector('#security-enrol').onclick=()=>enrol(status)
    }catch(e){showError(e)}
  }
  async function enrol(status){
    if(busy)return;busy=true
    const version=generation
    try {
      // Only our own unverified, abandoned setup may be removed. Never remove verified factors.
      if(pendingFactor){const {error}=await sb.auth.mfa.unenroll({factorId:pendingFactor});if(error)throw error;pendingFactor=null}
      const {data,error:enrolError}=await sb.auth.mfa.enroll({factorType:'totp',friendlyName:`Practitioner ${new Date().toISOString().slice(0,19)}`})
      if(enrolError)throw enrolError
      if(version!==generation)return
      pendingFactor=data.id
      frame('Connect your authenticator',`<p class="text-sm mb-4">Scan this code in your authenticator app. Save a secure backup before continuing.</p><img id="security-qr" alt="Authenticator setup QR code" style="width:220px;max-width:100%;margin:0 auto 16px"><details class="mb-4"><summary>Enter setup key manually</summary><code id="security-key" style="display:block;overflow-wrap:anywhere"></code></details><form id="security-verify">${codeField()}<label class="flex gap-2 text-sm mb-4"><input type="checkbox" required> I have a secure backup or second device for my authenticator.</label><button class="btn-primary w-full px-4 py-3 rounded-lg">${status.required?'Verify authenticator':'Verify and enable MFA'}</button></form><button id="security-cancel" class="underline text-sm mt-4">Cancel setup</button>`)
      root.querySelector('#security-qr').src=data.totp.qr_code.startsWith('data:')?data.totp.qr_code:`data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.totp.qr_code)}`
      root.querySelector('#security-key').textContent=data.totp.secret
      root.querySelector('form').onsubmit=e=>verify(e,data.id,!status.required)
      root.querySelector('#security-cancel').onclick=async()=>{if(busy)return;try{const {error}=await sb.auth.mfa.unenroll({factorId:data.id});if(error)throw error;pendingFactor=null;await open()}catch(e){error(e)}}
    }catch(e){showError(e)}finally{busy=false}
  }
  return {check,open,showError,get busy(){return busy||active},cancel(){generation++;active=false;pendingFactor=null;root.innerHTML=''}}
}
