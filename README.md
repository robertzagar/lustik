# Luštik (Sedmica) — Slovenska igra s kartami (PWA + WebRTC)

Tradicionalna slovenska igra s kartami **Luštik** (*Sedmica*) za mobilne telefone in brskalnike, s podporo za samostojno igro proti umetni inteligenci ter večigralski način preko Wi-Fi omrežja ali interneta (WebRTC / PeerJS).

### ✨ Pravila in funkcije
* **Pravila igre Luštik:**
  * Kup 32 kart (`7, 8, 9, 10, J, Q, K, A` v 4 barvah; v načinu 3 igralcev se odstranita `8♠` in `8♣`).
  * **Sedmica (`7`) pobere vse**, enaka vrednost pobere enako vrednost.
  * **Točkovanje (90 točk):** Vsaka **10** in **As** prineseta **10 točk**, zadnji štih pa dodatnih **10 točk**.
  * **Luštik (takojšnja zmaga):** Štiri enake karte v roki (`4×`) prinesejo takojšnjo zmago (`90 : 0`).
* **Načini igre:** `1 vs 1`, `1 vs 1 vs 1` ter `2 vs 2` (ekipno).
* **Večigralski način brez strežnika:** Gostitelj ustvari 4-črkovno kodo sobe, drugi igralci pa se pridružijo neposredno s svojega telefona.

### 🚀 Igraj in namesti
1. Odpri **[https://robertzagar.github.io/lustik/](https://robertzagar.github.io/lustik/)** v brskalniku Chrome na telefonu.
2. Tapni **Namesti aplikacijo** (ali meni Chrome → **Namesti aplikacijo**).

---

### 🛠️ Razvoj
Začetna zasnova igre je bila ustvarjena s pomočjo lokalnega AI, nato pa močno nadgrajena z **večigralskim načinom v realnem času (s 4-črkovno kodo sobe)**, naprednejšim verjetnostnim 1v1 računalniškim nasprotnikom, vizualnim razkritjem kart ob Luštiku ter izboljšano mobilno PWA izkušnjo.

[![Donate with PayPal](https://img.shields.io/badge/Donate-PayPal-00457C?style=for-the-badge&logo=paypal&logoColor=white)](https://paypal.me/robertzagar)
