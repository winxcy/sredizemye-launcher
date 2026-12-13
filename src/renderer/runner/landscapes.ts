import harbour from './views/harbour.png';
import fair from './views/fair.jpg';
import marble from './views/marble.jpg';
import sunset from './views/sunset.jpg';
import hall from './views/hall.jpg';
import throne from './views/throne.jpg';
import watch from './views/watch.jpg';
import pass from './views/pass.jpg';
import court from './views/court.jpg';
import festival from './views/festival.jpg';
import fort from './views/fort.jpg';
import gables from './views/gables.jpg';
import lodge from './views/lodge.jpg';
import meadow from './views/meadow.jpg';
import sloop from './views/sloop.jpg';
import statue from './views/statue.jpg';

// The original server screenshots have different horizon lines. Reframe them
// above the track, keeping the source aspect ratio on wide and compact windows.
export const vistas = {
  harbour: [harbour, 20], fair: [fair, 21], marble: [marble, 24], sunset: [sunset, 20],
  hall: [hall, 11], throne: [throne, 14], watch: [watch, 13], pass: [pass, 15],
} as const;

export const paintings = [festival, sloop, lodge, meadow, gables, fort, court, statue];
