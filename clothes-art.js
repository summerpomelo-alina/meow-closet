/* =========================================================
   喵衣櫥 — 分類插畫
   跟四隻貓的插畫同一套畫法：粉嫩平塗＋深棕描邊。
   每張都是 64×64 的 SVG，沒有照片時當縮圖用。
   ========================================================= */
'use strict';
(() => {
  const C = {
    ink: '#5B4B42', paper: '#FFFDF8', cream: '#F7EBD9', oat: '#E9D9C1', camel: '#D9B48A',
    pink: '#F2C9C2', rose: '#E3A39B', blue: '#A8C2E3', denim: '#8EA8C9', leaf: '#B9CB9F',
    butter: '#F3D58A', stone: '#B8AEA6', brown: '#9C7357', lilac: '#CDBFDD',
  };
  const wrap = inner => `<svg class="cloth-art" viewBox="0 0 64 64" aria-hidden="true">` +
    `<g fill="none" stroke="${C.ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g></svg>`;
  const soft = `stroke-opacity=".45" stroke-width="1.5"`;

  const ART = {
    // 上衣：圓領 T 恤＋小貓掌印
    衣服: `
      <path d="M22 12l-12 7l5 10l6-3v26h22V26l6 3l5-10l-12-7c-1 4-5 7-10 7s-9-3-10-7Z" fill="${C.pink}"/>
      <path d="M22 12c1 4 5 7 10 7s9-3 10-7" fill="${C.paper}"/>
      <circle cx="32" cy="38" r="3" fill="${C.paper}" ${soft}/>
      <circle cx="28" cy="33.5" r="1.4" fill="${C.paper}" ${soft}/><circle cx="32" cy="32" r="1.4" fill="${C.paper}" ${soft}/><circle cx="36" cy="33.5" r="1.4" fill="${C.paper}" ${soft}/>`,

    // 褲子：寬褲
    褲子: `
      <path d="M19 10h26l3 44H35l-3-28l-3 28H16Z" fill="${C.denim}"/>
      <path d="M19 16h26" ${soft}/>
      <path d="M32 16v10" ${soft}/>
      <path d="M23 20c1 3 3 4 5 4M41 20c-1 3-3 4-5 4" ${soft}/>`,

    // 裙子：百褶裙
    裙子: `
      <path d="M22 12h20l9 38c-6 3-13 4-19 4s-13-1-19-4Z" fill="${C.lilac}"/>
      <path d="M22 18h20" ${soft}/>
      <path d="M27 18l-4 34M32 18v36M37 18l4 34" ${soft}/>`,

    // 外套：長版大衣
    外套: `
      <path d="M24 10l-12 6l-3 32h8l2-20v28h26V28l2 20h8l-3-32l-12-6l-8 12Z" fill="${C.camel}"/>
      <path d="M24 10l8 12l8-12" fill="${C.oat}"/>
      <path d="M32 22v34" />
      <circle cx="28.5" cy="32" r="1.4" fill="${C.ink}" stroke="none"/><circle cx="28.5" cy="40" r="1.4" fill="${C.ink}" stroke="none"/>
      <path d="M21 44h6M37 44h6" ${soft}/>`,

    // 內搭：細肩背心
    內搭: `
      <path d="M24 10v8c-3 3-5 7-5 12v24h26V30c0-5-2-9-5-12v-8" fill="${C.cream}"/>
      <path d="M24 18c3 3 5 4 8 4s5-1 8-4" />
      <path d="M22 46h20" ${soft}/>
      <path d="M30 28l2 2l2-2" stroke="${C.rose}"/>`,

    // 鞋子：側面的休閒鞋
    鞋子: `
      <path d="M9 44c0-6 1-12 3-16h11c2 4 6 7 12 8l13 3c5 1 7 4 7 8v3H9Z" fill="${C.paper}"/>
      <path d="M9 47h47v3c0 1-1 2-2 2H11c-1 0-2-1-2-2Z" fill="${C.stone}"/>
      <path d="M12 28h11" />
      <path d="M26 33l3-3M30 35l3-3M34 36l3-3" ${soft}/>
      <path d="M44 38c2 2 3 5 3 8" ${soft}/>`,

    // 配件：小包包
    配件: `
      <path d="M22 26c0-8 4-13 10-13s10 5 10 13" />
      <rect x="12" y="25" width="40" height="28" rx="6" fill="${C.rose}"/>
      <path d="M12 34h40" ${soft}/>
      <rect x="28" y="31" width="8" height="6" rx="1.5" fill="${C.butter}"/>`,

    // 其他：衣架
    其他: `
      <path d="M32 22v-3c0-3 5-3 5-7s-3-5-5-5s-5 1-5 4" />
      <path d="M32 22L8 40c-2 2-1 5 2 5h44c3 0 4-3 2-5Z" fill="${C.oat}"/>
      <path d="M14 41h36" ${soft}/>`,
  };

  // 自訂分類用關鍵字找最接近的插畫，找不到就用衣架
  const KEYWORDS = [
    [/鞋|靴|拖|涼鞋|球鞋/, '鞋子'], [/褲|牛仔|短褲|丹寧/, '褲子'], [/裙/, '裙子'],
    [/外套|大衣|夾克|風衣|西裝|羽絨|罩衫|開襟/, '外套'], [/內搭|背心|內衣|發熱|打底|bra/i, '內搭'],
    [/包|帽|圍巾|飾|襪|皮帶|眼鏡|配件|首飾|耳環/, '配件'], [/洋裝|連身/, '裙子'],
    [/衣|T恤|上衣|襯衫|毛衣|針織|帽T|衛衣/i, '衣服'],
  ];
  function artKey(cat) {
    if (ART[cat]) return cat;
    const hit = KEYWORDS.find(([re]) => re.test(cat || ''));
    return hit ? hit[1] : '其他';
  }
  window.clothArt = cat => wrap(ART[artKey(cat)]);
})();
