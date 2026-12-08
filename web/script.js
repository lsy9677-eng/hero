'use strict';

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._tm);
  showToast._tm = setTimeout(() => t.classList.add('hidden'), 2200);
}

// 설치·사용설명서 탭 전환
document.querySelectorAll('.s-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.s-tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.step-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('step-' + btn.dataset.step).classList.add('active');
  });
});

// 인터랙티브 데모 카드 체험
document.querySelectorAll('#demoActions .d-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const reply = btn.dataset.reply;
    const chat = document.getElementById('demoChat');
    const me = document.createElement('div');
    me.className = 'd-msg me';
    me.textContent = reply;
    chat.appendChild(me);

    const sys = document.createElement('div');
    sys.className = 'd-sys';
    sys.textContent = reply === '허락, 실행해'
      ? '권한 15분 허락 완료 → 임시 파일 3개 정리를 마쳤습니다!'
      : reply === '삭제는 하지 마'
      ? '삭제 작업을 취소하고 요약 문서만 안전하게 보관했습니다.'
      : '요약.md 미리보기 창을 열었습니다.';
    chat.appendChild(sys);
    document.getElementById('demoActions').innerHTML = '<span style="font-size:12px;color:#16A34A;font-weight:700">✓ 처리 완료</span>';
    chat.scrollTop = chat.scrollHeight;
  });
});

// 명령어·이메일·프롬프트 복사
document.querySelectorAll('.copy-btn').forEach(btn => {
  btn.addEventListener('click', async () => {
    const text = btn.dataset.copyText || document.getElementById(btn.dataset.copy).textContent;
    try { await navigator.clipboard.writeText(text); showToast('클립보드에 복사되었습니다!'); }
    catch (e) { showToast('복사에 실패했습니다.'); }
  });
});

document.querySelectorAll('.prompt-card').forEach(card => {
  card.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(card.dataset.prompt); showToast('프롬프트가 복사되었습니다! 제미에 붙여넣어 보세요.'); }
    catch (e) { showToast('복사에 실패했습니다.'); }
  });
});
