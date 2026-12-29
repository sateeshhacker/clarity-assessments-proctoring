export const questions = [
 ['Which number comes next: 2, 4, 8, 16, …?', ['20', '24', '32', '36']],
 ['What is 15% of 200?', ['15', '20', '30', '45']],
 ['Choose the word closest in meaning to “concise”.', ['Brief', 'Complex', 'Distant', 'Uncertain']],
 ['A train travels 120 km in 2 hours. What is its average speed?', ['40 km/h', '60 km/h', '80 km/h', '100 km/h']],
 ['Which of these is a prime number?', ['21', '27', '29', '33']],
 ['If all roses are flowers, which statement must be true?', ['All flowers are roses', 'Every rose is a flower', 'No roses are flowers', 'All flowers are red']],
 ['What is the area of a rectangle 8 cm long and 5 cm wide?', ['13 cm²', '26 cm²', '40 cm²', '80 cm²']],
 ['Choose the correctly spelled word.', ['Accomodate', 'Acommodate', 'Accommodate', 'Acomodate']],
 ['A fair coin is tossed once. What is the probability of heads?', ['0', '1/4', '1/2', '1']],
 ['Which practice best protects an online account?', ['Sharing passwords', 'Reusing passwords', 'Enabling multifactor authentication', 'Disabling updates']]
].map(([text, options], index) => ({ id: index + 1, text, options }));
