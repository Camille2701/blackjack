import { Rooms } from './rooms.js';

describe('Rooms', () => {
  it('isole les membres par salle', () => {
    const rooms = new Rooms<string>();
    rooms.join('t1', 'a');
    rooms.join('t1', 'b');
    rooms.join('t2', 'c');
    expect(rooms.members('t1')).toEqual(['a', 'b']);
    expect(rooms.members('t2')).toEqual(['c']);
  });

  it('retire un membre et oublie une salle vide', () => {
    const rooms = new Rooms<string>();
    rooms.join('t1', 'a');
    rooms.leave('t1', 'a');
    rooms.leave('t1', 'a'); // sans effet
    expect(rooms.members('t1')).toEqual([]);
  });
});
