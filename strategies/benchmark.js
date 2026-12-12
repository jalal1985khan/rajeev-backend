'use strict';
const {fair,best,vector}=require('../intelligence/probability');
const {fixed}=require('./fixed-player');
const frequency=require('./frequency');
const previous=require('./previous-winner');
const historical=require('./historical');
function predictions(counts,last,rand) {
  return {P8:fixed(8),P9:fixed(9),P10:fixed(10),P11:fixed(11),
    frequency:frequency(counts),previous:previous(last),historical:historical(counts),
    probability:{pick:best(fair),probabilities:fair},
    random:{pick:8+Math.floor(rand()*4),probabilities:vector(()=>0.25)}};
}
module.exports={predictions};
