// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ps
module live_collections_memory (
  input bit clk,
  input bit [7:0] step,
  output bit [7:0] result
);
  bit [7:0] dynamic_values[] /* verilator public_flat_rw */;
  bit [7:0] queue_values[$] /* verilator public_flat_rw */;
  bit [7:0] keyed_values[int] /* verilator public_flat_rw */;
  bit [7:0] named_values[string] /* verilator public_flat_rw */;
  string name_key /* verilator public_flat_rw */;
  always @(posedge clk) begin
    case (step)
      1: begin
        dynamic_values = '{8'h12, 8'h34};
        queue_values = '{8'h56, 8'h78};
        keyed_values[-3] = 8'h81;
        named_values["a.b x]"] = 8'h42;
        named_values["alt"] = 8'h37;
        name_key = "a.b x]";
        if ($test$plusargs("byte_keys")) begin
          name_key = "\377.";
          named_values[name_key] = 8'h64;
          named_values["\303\277."] = 8'h18;
        end
      end
      3: begin
        dynamic_values = new[1](dynamic_values);
        void'(queue_values.pop_front());
        keyed_values.delete(-3);
        named_values.delete("a.b x]");
        name_key = "alt";
        if ($test$plusargs("byte_keys")) begin
          named_values.delete("\377.");
          name_key = "\303\277.";
        end
      end
      5: begin
        dynamic_values = new[3](dynamic_values);
        dynamic_values[1] = 8'hAB;
        dynamic_values[2] = 8'hCD;
        if ($test$plusargs("collection_queries")) begin
          dynamic_values = new[4](dynamic_values);
          dynamic_values[3] = 8'h03;
        end
        queue_values.push_back(8'hEF);
        queue_values.push_back(8'h91);
        if ($test$plusargs("collection_reads")) queue_values.push_back(8'he1);
        keyed_values[-3] = 8'h19;
        named_values["a.b x]"] = 8'h28;
        name_key = "a.b x]";
        if ($test$plusargs("byte_keys")) begin
          name_key = "\377.";
          named_values[name_key] = 8'h29;
        end
      end
      7: begin
        dynamic_values.delete();
        queue_values.delete();
        keyed_values.delete();
        named_values.delete();
        name_key = "untracked";
        if ($test$plusargs("online_assoc")) begin
          named_values["found. [7]"] = 8'h5a;
          keyed_values[-2] = 8'h51;
          name_key = "found. [7]";
        end
      end
      9: begin
        if ($test$plusargs("online_assoc")) begin
          named_values.delete("found. [7]");
          keyed_values.delete(-2);
        end
      end
      default: ;
    endcase
    result = 0;
    if (dynamic_values.size() != 0) result ^= dynamic_values[0];
    if (queue_values.size() != 0) result ^= queue_values[0];
  end
endmodule

`ifndef VERILATOR
module live_collections_tb;
  bit clk = 0;
  bit [7:0] step = 0;
  wire [7:0] result;
  live_collections_memory dut(.*);
  always #1ns clk = !clk;
  always @(negedge clk) step = step + 2;
  initial begin
    step = 1;
    #10ns $finish;
  end
endmodule
`endif
