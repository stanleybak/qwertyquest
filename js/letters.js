// What the letters say. Each neighbor has lines about their own building, and
// there are a few that suit any letter. A player only gets lines they can type
// with the keys they know, so the lists run from very plain words to harder
// ones. Lines are stored plain; main.js adds a capital and a full stop for
// players who have learned those.
export default {
  any: ['all the kids said hi', 'i like it a lot here', 'it is a great idea', 'write back soon', 'see you next week', 'thank you so much',
    'we miss you', 'i hope you have a good day', 'come and visit us soon', 'this letter is just for you'],
  grandma: ['i liked the tea a lot', 'the tea set looks great', 'the house is so good at last', 'thank you for the warm hat',
    'i will visit you on sunday', 'your new sofa is so soft', 'the clock in the hall is lovely', 'please save me a cup of tea'],
  roomkid: ['i like the kites a lot', 'let us ride the sleds', 'the kite goes so high', 'your toys are the best',
    'can we race again soon', 'i will bring my ball', 'that last race was so fast', 'your room is the best in town'],
  baker: ['the tarts taste so good', 'i like the treats a lot', 'the bread was warm and soft', 'please bake a cake for the party',
    'save me a cookie', 'your pies are the best in town', 'the bakery smells so good', 'can i have six buns on friday'],
  petshop: ['the turtle eats a lot', 'feed the fish at four', 'the dog is tired', 'my cat loves the new toy',
    'do you have a small bird', 'the hamster is safe and happy', 'the rabbit ate all the carrots', 'how old is the green parrot'],
  librarian: ['i like that tale a lot', 'i read all the tales', 'the title is a good guide', 'the book about stars was great',
    'may i keep the book one more week', 'save me a story about dragons', 'i will bring the books back on monday', 'the library is so quiet'],
  scientist: ['the test is a great idea', 'the fluid is hot', 'the lights are so good', 'did the experiment work',
    'your magnet is very strong', 'i saw the moon in your telescope', 'the lab smells like eggs', 'what will you invent next'],
  guide: ['the art is so old', 'i like the gold jar', 'the old tiles look great', 'the dinosaur bones are huge',
    'the crown looks so shiny', 'we will visit the museum on friday', 'the statue is very tall', 'is the mummy real'],
  captain: ['the sail is all set', 'tie the sail to the side', 'the tide is high at four', 'the boat ride was so much fun',
    'is the sea calm today', 'save me a seat on the next trip', 'i saw a crab on the dock', 'the anchor is very heavy'],
  zookeeper: ['the giraffe is so tall', 'the seals like the fish', 'the old tiger is tired', 'the animals are all safe now',
    'how is the baby elephant', 'the owl looked right at me', 'the butterfly sat on my hand', 'can i feed the giraffe'],
  toymaker: ['i like the little sled', 'the doll is so real', 'the red kite is great', 'the toy train runs so well',
    'can you fix my robot', 'the yo yo spins for ages', 'the teddy bear is so soft', 'please make me a wooden boat'],
  conductor: ['the flute is so loud', 'i like the fast duet', 'the old flute is good', 'the drums were so loud',
    'play that happy tune again', 'the concert was wonderful', 'i can hum the whole song', 'can i try the trumpet'],
  pirate: ['the gold is all safe', 'i hid the jade at the lake', 'dig at the old tree', 'follow the arrows to the treasure',
    'the map was in my boot', 'keep the coins in a safe place', 'the parrot told me the secret', 'is there more gold on the island'],
  gardener: ['the roots like the soil', 'the leaf is as red as a rose', 'the seeds are all sold', 'your carrots taste so sweet',
    'the rabbit is back again', 'water the garden at sunset', 'the peas are ready to pick', 'can i have some flower seeds'],
};
