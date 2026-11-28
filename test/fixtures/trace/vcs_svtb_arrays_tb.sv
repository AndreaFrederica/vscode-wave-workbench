// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ns
module vcs_svtb_arrays_tb;
  class item;
    int data[2:1];
    int dynamicArray[];
    int queue[$];
    int assoc[int];
    function new(int seed);
      data = '{seed+1,seed+2};
      dynamicArray = '{seed+3, seed+4};
      queue = '{seed+5, seed+6};
      assoc[3] = seed+7;
      assoc[9] = seed+8;
    endfunction
  endclass
  int observation;
  task automatic inner(item obj, item incoming[2]);
    item handles[2] = incoming;
    int arr[3:2][1:0] = '{'{10,20},'{30,40}};
    int inner_local = obj.data[2] + 100;
    #1 observation = inner_local + arr[2][0];
  endtask
  task automatic outer(int seed);
    item local_alias = new(seed);
    item handles[2];
    handles[0] = local_alias;
    inner(local_alias, handles);
  endtask
  initial begin
    #1;
    fork
      outer(4);
      outer(9);
    join
    #20 $finish;
  end
endmodule
