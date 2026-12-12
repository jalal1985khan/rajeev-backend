'use strict';
const {distribution,best,fair}=require('../intelligence/probability');
module.exports=counts=>{
  const probabilities=distribution(counts,fair,32);
  return {pick:best(probabilities),probabilities};
};
