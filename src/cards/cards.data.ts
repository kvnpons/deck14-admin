export interface CardPerson {
  slug: string;
  username: string;
  name: string;
  position: string;
  phone: string;
}

export const MESSENGER_URL = 'https://www.facebook.com/deck14mobilebar';
export const RELATIONS_EMAIL = 'manuelkevin.ponce@gmail.com';
export const RELATIONS_BCC = 'pauljohnvelasco.caltrade@gmail.com';

export const CARDS: CardPerson[] = [
  { slug: 'kevin-ponce', username: 'kevin', name: 'Kevin Ponce', position: 'Co-founder', phone: '09178370836' },
  { slug: 'paul-john-velasco', username: 'pauljohn', name: 'Paul John Velasco', position: 'Co-founder', phone: '09052193354' },
];
