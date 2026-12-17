// Configuração da loja Monark.
// WhatsApp que recebe os pedidos: só dígitos, com 55 + DDD + número. Ex.: "5531999999999".
// Enquanto estiver vazio, o pedido abre o WhatsApp para o cliente escolher o contato.
window.MONARK_WHATSAPP = "";

// Pagamento online pelo PagBank (Pix e cartão). O token fica só na Vercel (PAGBANK_TOKEN).
// Coloque false para voltar a fechar todos os pedidos só pelo WhatsApp.
window.MONARK_PAGBANK = true;
