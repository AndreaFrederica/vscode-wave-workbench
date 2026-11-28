// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

interface verification_link_if;
  bit clk;
  bit rst_n;
  logic [108:0] h2d = '0;
  logic [65:0] d2h = '0;
endinterface

module vcs_uvm_transactions_tb;
  import uvm_pkg::*;
  verification_link_if link();
  always #1 link.clk = !link.clk;

  class transfer extends uvm_sequence_item;
    int unsigned source_id;
    int unsigned address;
    function new();
      super.new("transfer");
    endfunction
  endclass

  class transfer_sequence extends uvm_sequence #(transfer);
    function new();
      super.new("request_sequence");
    endfunction
    virtual task body();
      transfer request = new;
      start_item(request);
      request.source_id = 3;
      request.address = 'h40002000;
      finish_item(request);
    endtask
  endclass

`ifdef WAVE_NESTED_UVM_SEQUENCES
  class child_sequence extends uvm_sequence #(transfer);
    function new();
      super.new("child_sequence");
    endfunction
    virtual task body();
      #2;
    endtask
  endclass

  class parent_sequence extends uvm_sequence #(transfer);
    child_sequence child;
`ifdef WAVE_UVM_SEQUENCE_FIELD_VALUES
    string wave_label = "'b01";
    child_sequence wave_peer;
`endif
    function new(string name = "parent_sequence");
      super.new(name);
      child = new;
    endfunction
    virtual task body();
      #1;
      child.start(get_sequencer(), this);
      #1;
    endtask
  endclass
`endif

  class transfer_driver extends uvm_driver #(transfer);
    virtual verification_link_if bus;
    int records;
`ifdef WAVE_NATIVE_TRANSACTIONS
    longint unsigned request_stream, response_stream, sequence_record;
`endif
    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction
    virtual task run_phase(uvm_phase phase);
      transfer request;
`ifdef WAVE_NATIVE_TRANSACTIONS
      longint unsigned request_record, response_record;
      int unsigned source_id, address;
`endif
      seq_item_port.get_next_item(request);
      @(negedge bus.clk);
      bus.h2d = {1'b1, 3'd4, 3'b000, 2'd2, request.source_id[7:0],
                 request.address, 4'hf, 32'h0, 23'h0, 1'b1};
      bus.d2h[0] = 1;
      @(posedge bus.clk);
`ifdef WAVE_NATIVE_TRANSACTIONS
      source_id = request.source_id;
      address = request.address;
      request_record = $fsdbTrans_begin(request_stream, "+type+transaction");
      $fsdbTrans_set_label(request_record, "TL-UL request");
      $fsdbTrans_add_attribute(request_record, source_id);
      $fsdbTrans_add_attribute(request_record, address);
      $fsdbTrans_add_relation("parent_child", sequence_record, request_record);
`endif
      $fdisplay(records,
                "{\"kind\":\"transaction\",\"path\":\"%s\",\"component\":\"%s\",\"sequence\":\"%s\",\"tick\":\"%0d\",\"attributes\":{\"source_id\":%0d,\"address\":%0d}}",
                request.get_name(), get_full_name(), request.get_parent_sequence().get_name(),
                $time, request.source_id, request.address);
      @(negedge bus.clk);
      bus.h2d[108] = 0;
      bus.d2h = {1'b1, 3'd1, 3'b000, 2'd2, request.source_id[7:0],
                 1'b0, 32'h12345678, 14'h0, 1'b0, 1'b1};
`ifdef WAVE_NATIVE_TRANSACTIONS
      @(posedge bus.clk);
      response_record = $fsdbTrans_begin(response_stream, "+type+transaction");
      $fsdbTrans_set_label(response_record, "TL-UL response");
      $fsdbTrans_add_attribute(response_record, source_id);
      $fsdbTrans_end(request_record);
      // This VCS dumper stores the second task argument as the NPI master.
      $fsdbTrans_add_relation("succ_pred", response_record, request_record);
`endif
      @(negedge bus.clk);
`ifdef WAVE_NATIVE_TRANSACTIONS
      $fsdbTrans_end(response_record);
`endif
      bus.d2h[65] = 0;
      seq_item_port.item_done();
    endtask
  endclass

  initial begin
    transfer_driver driver;
    uvm_sequencer #(transfer) sequencer;
    transfer_sequence seq;
`ifdef WAVE_NESTED_UVM_SEQUENCES
    parent_sequence nested;
`ifdef WAVE_UVM_SEQUENCE_FIELD_VALUES
    child_sequence earlier_child;
`endif
`ifdef WAVE_UVM_SEQUENCE_ARRAYS
    parent_sequence fixed_seq[2:-1];
    parent_sequence dynamic_seq[];
    parent_sequence queued_seq[$];
    parent_sequence named_seq[string];
    parent_sequence sparse_seq[int];
`endif
`ifdef WAVE_UVM_SEQUENCE_CATALOG
    parent_sequence other;
    uvm_sequencer #(transfer) other_sequencer;
`endif
`endif
`ifdef WAVE_NATIVE_TRANSACTIONS
    longint unsigned sequence_stream;
`endif
    $dumpfile("transactions.vcd");
    $dumpvars(0, link.clk, link.rst_n, link.h2d, link.d2h);
    driver = new("driver", null);
    sequencer = new("sequencer", null);
    seq = new;
    driver.bus = link;
    driver.records = $fopen("verification.jsonl", "w");
    if (!driver.records) $fatal(1, "Could not open verification.jsonl");
    driver.seq_item_port.connect(sequencer.seq_item_export);
    driver.seq_item_port.resolve_bindings();
    #2 link.rst_n = 1;
`ifdef WAVE_NATIVE_TRANSACTIONS
    sequence_stream = $fsdbTrans_create_stream_begin("uvm.sequencer.request_sequence");
    $fsdbTrans_create_stream_end(sequence_stream);
    driver.request_stream = $fsdbTrans_create_stream_begin("uvm.driver.requests");
    $fsdbTrans_create_stream_end(driver.request_stream);
    driver.response_stream = $fsdbTrans_create_stream_begin("uvm.driver.responses");
    $fsdbTrans_create_stream_end(driver.response_stream);
    driver.sequence_record = $fsdbTrans_begin(sequence_stream, "+type+group");
    $fsdbTrans_set_label(driver.sequence_record, "request_sequence");
    if (!driver.sequence_record) $fatal(1, "Could not begin native transaction capture");
`endif
    fork
      driver.run_phase(null);
      seq.start(sequencer);
    join
`ifdef WAVE_NATIVE_TRANSACTIONS
    $fsdbTrans_end(driver.sequence_record);
`endif
    $fclose(driver.records);
`ifdef WAVE_NESTED_UVM_SEQUENCES
`ifdef WAVE_UVM_SEQUENCE_FIELD_VALUES
    if ($test$plusargs("WAVE_UVM_SHIFT_CHILD_ID")) earlier_child = new;
`endif
    nested = new;
`ifdef WAVE_UVM_SEQUENCE_ARRAYS
    fixed_seq[-1] = new("fixed_sequence");
    dynamic_seq = new[2];
    dynamic_seq[1] = new("dynamic_sequence");
    queued_seq[0] = null;
    queued_seq[1] = new("queued_sequence");
    named_seq["primary lane"] = new("named_sequence");
    named_seq["alias"] = fixed_seq[-1];
    sparse_seq[-17] = new("sparse_sequence");
    fork
      begin
        #2 fixed_seq[-1].start(sequencer);
      end
      begin
        #3 dynamic_seq[1].start(sequencer);
      end
      begin
        #4 queued_seq[1].start(sequencer);
      end
      begin
        #5 named_seq["primary lane"].start(sequencer);
      end
      begin
        #6 sparse_seq[-17].start(sequencer);
      end
    join
`endif
`ifdef WAVE_UVM_SEQUENCE_CATALOG
    other = new;
    other_sequencer = new("other_sequencer", null);
    fork
`ifdef WAVE_UVM_SEQUENCE_FIELD_VALUES
      begin
        #4;
        if (!$test$plusargs("WAVE_UVM_FIELD_VARIANT")) begin
          nested.wave_label = "First value";
          nested.wave_peer = nested.child;
        end else begin
          nested.wave_label = "first value";
        end
        nested.wave_label = "Second\nvalue";
        nested.wave_peer = other.child;
        #3;
        nested.wave_label = $test$plusargs("WAVE_UVM_FIELD_VARIANT") ? "done" : "";
        nested.wave_peer = null;
      end
`endif
      begin
        #1 nested.start(sequencer);
        nested.start(sequencer);
      end
      begin
        #1 other.start(other_sequencer);
        #1 other.start(other_sequencer);
      end
    join
`else
    #1 nested.start(sequencer);
    nested.start(sequencer);
`endif
`endif
    #2 $finish;
  end
endmodule
