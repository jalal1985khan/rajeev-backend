'use strict';
const {distribution,best}=require('../intelligence/probability');
module.exports=counts=>{
  const probabilities=distribution(counts);
  return {pick:best(probabilities),probabilities};
};
