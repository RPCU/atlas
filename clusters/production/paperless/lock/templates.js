// What each kind of dossier needs. To add one, copy a block: nothing else changes.
//   name    shown on the page
//   words   a document fits when its title, type, tags or correspondent has one of
//           them. No accents, capitals or punctuation; the start of a word is enough
//   not     ...unless it has one of these
//   count   how many are needed: the newest ones get ticked
//   months  older than this is "too old" (left out: never)
//   hint    shown under the name
const TEMPLATES = [
  {
    name: "Flat rental",
    items: [
      {
        name: "Identity",
        words: [
          "carte d identite",
          "carte nationale d identite",
          "cni",
          "passeport",
          "passport",
          "identity card",
          "titre de sejour",
          "residence permit",
        ],
        count: 1,
        hint: "Check that it has not expired.",
      },
      {
        name: "Proof of address",
        words: [
          "quittance",
          "rent receipt",
          "attestation d hebergement",
          "justificatif de domicile",
          "proof of address",
        ],
        count: 3,
        months: 4,
        hint: "The last three rent receipts, or one letter from your host.",
      },
      {
        name: "Work",
        words: [
          "contrat de travail",
          "attestation employeur",
          "attestation de travail",
          "employment contract",
          "work contract",
          "certificat de scolarite",
        ],
        count: 1,
      },
      {
        name: "Payslips",
        words: [
          "bulletin de paie",
          "bulletin de salaire",
          "fiche de paie",
          "payslip",
          "pay slip",
        ],
        count: 3,
        months: 4,
      },
      {
        name: "Tax notice",
        words: ["avis d impo", "avis de situation declarative", "tax notice"],
        not: ["fonciere", "habitation"],
        count: 1,
        months: 13,
      },
    ],
  },
  { name: "Something else", items: [] },
];
