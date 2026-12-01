// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module aggregate_force_tb;
  typedef struct packed { logic [7:0] data; logic flag; } fields_t;
  typedef union packed { fields_t fields; logic [8:0] raw; } packed_u;
  typedef struct { fields_t nested; logic [7:0] other; } unpacked_s;
  packed_u u;
  unpacked_s record;
  fields_t words[0:1];
  fields_t dyn[];
  fields_t queue[$];
  fields_t assoc[int];
  always begin
    u.raw = 'h025;
    record.nested = 9'h027;
    words[1] = 9'h029;
    #3;
    u.raw = 'h145;
    record.nested = 9'h147;
    words[1] = 9'h149;
    #3;
  end
  initial begin
    dyn = new[1]; dyn[0] = 'h45;
    queue.push_back(9'h47); assoc[2] = 'h49;
    #10 $finish;
  end
endmodule
